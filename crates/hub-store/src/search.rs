use crate::error::StoreError;
use crate::redaction::redact_sensitive_string;
use crate::StateStore;
use hub_contracts::acp::is_acp_observer_session_id;
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::{
    RichBlock, RichLogEntry, RichScalarValue, RichTableCellValue, RichTableRow,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::graph::{GraphOpRecord, GraphProjection, DEFAULT_GRAPH_BRANCH_ID};
use hub_contracts::search::{
    WorkspaceSearchHit, WorkspaceSearchHitKind, WorkspaceSearchMatchRange, WorkspaceSearchQuery,
};
use rusqlite::{params, types::Value as SqlValue, Connection};
use serde_json::Value;
use std::collections::HashMap;
use widget_pkg::WidgetManifest;

const ACP_DRAWER_SESSION_ID: &str = "acp-drawer";
const MAX_WIDGETS_SCANNED: usize = 500;
const MAX_SESSIONS_SCANNED: usize = 100;
const MAX_HITS_PER_SESSION: usize = 2;
const MAX_RICH_EXTRACT_DEPTH: usize = 10;
const MAX_EXTRACTED_TEXT_BYTES: usize = 64 * 1024;
const MAX_HTML_INPUT_BYTES: usize = 256 * 1024;
const SNIPPET_CONTEXT_BEFORE_CHARS: usize = 35;
const SNIPPET_CONTEXT_AFTER_CHARS: usize = 45;
const SNIPPET_MAX_CHARS: usize = 128;

type GraphProjectionResolver<'a> = &'a dyn Fn(&str, &str, &[GraphOpRecord]) -> GraphProjection;

#[derive(Debug)]
struct ScoredHit {
    score: u32,
    hit: WorkspaceSearchHit,
}

impl StateStore {
    /// Lightweight, read-only SQLite full-text search across non-archived deliverable artifacts
    /// (`markdown`, `rich`, `pr`, `graph`, `html`) and ACP conversation messages (`user`/`assistant`).
    ///
    /// Never persists background indices; redacts any secret patterns or known plaintexts before
    /// constructing snippets and UTF-16 `matchRanges`.
    pub fn search_workspace_content(
        &self,
        query: &WorkspaceSearchQuery,
        secret_plaintexts: &[String],
    ) -> Result<Vec<WorkspaceSearchHit>, StoreError> {
        self.search_workspace_content_internal(query, secret_plaintexts, None)
    }

    pub fn search_workspace_content_with_graph_resolver<F>(
        &self,
        query: &WorkspaceSearchQuery,
        secret_plaintexts: &[String],
        resolve_graph: F,
    ) -> Result<Vec<WorkspaceSearchHit>, StoreError>
    where
        F: Fn(&str, &str, &[GraphOpRecord]) -> GraphProjection,
    {
        self.search_workspace_content_internal(query, secret_plaintexts, Some(&resolve_graph))
    }

    fn search_workspace_content_internal(
        &self,
        query: &WorkspaceSearchQuery,
        secret_plaintexts: &[String],
        resolve_graph: Option<GraphProjectionResolver<'_>>,
    ) -> Result<Vec<WorkspaceSearchHit>, StoreError> {
        if !query.has_minimum_length() {
            return Ok(Vec::new());
        }
        let limit = query.normalized_limit();
        if limit == 0 {
            return Ok(Vec::new());
        }

        let tokens = tokenize_query(query.trimmed_query());
        if tokens.is_empty() {
            return Ok(Vec::new());
        }

        let canvas_filter = query
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let canvas_names = load_canvas_name_map(&conn)?;

        let mut scored_hits = Vec::new();
        collect_artifact_hits(
            &conn,
            &canvas_names,
            canvas_filter,
            &tokens,
            secret_plaintexts,
            limit,
            resolve_graph,
            &mut scored_hits,
        )?;
        collect_session_hits(
            &conn,
            &canvas_names,
            canvas_filter,
            &tokens,
            secret_plaintexts,
            limit,
            &mut scored_hits,
        )?;

        scored_hits.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.hit.updated_at.cmp(&a.hit.updated_at))
                .then_with(|| hit_kind_rank(a.hit.kind).cmp(&hit_kind_rank(b.hit.kind)))
                .then_with(|| a.hit.target_id.cmp(&b.hit.target_id))
                .then_with(|| b.hit.message_seq.cmp(&a.hit.message_seq))
        });

        scored_hits.truncate(limit);
        Ok(scored_hits.into_iter().map(|entry| entry.hit).collect())
    }
}

fn hit_kind_rank(kind: WorkspaceSearchHitKind) -> u8 {
    match kind {
        WorkspaceSearchHitKind::Artifact => 0,
        WorkspaceSearchHitKind::Session => 1,
    }
}

fn tokenize_query(trimmed: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    for part in trimmed.split_whitespace() {
        let clean = part.trim();
        if clean.is_empty() {
            continue;
        }
        if !tokens.iter().any(|existing: &String| existing == clean) {
            tokens.push(clean.to_string());
        }
        if tokens.len() >= 8 {
            break;
        }
    }
    tokens
}

fn load_canvas_name_map(conn: &Connection) -> Result<HashMap<String, String>, StoreError> {
    let mut stmt = conn.prepare("SELECT id, name FROM canvases")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut map = HashMap::new();
    for row in rows {
        let (id, name) = row?;
        map.insert(id, name);
    }
    Ok(map)
}

fn resolve_canvas_name(canvas_names: &HashMap<String, String>, canvas_id: &str) -> String {
    if let Some(name) = canvas_names.get(canvas_id) {
        return name.clone();
    }
    if canvas_id == DEFAULT_CANVAS_ID {
        return "默认画布".to_string();
    }
    canvas_id.to_string()
}

fn load_widget_placements_map(
    conn: &Connection,
) -> Result<HashMap<String, Vec<(String, bool)>>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT widget_id, canvas_id, visible
         FROM canvas_layout
         ORDER BY visible DESC, z_index DESC, canvas_id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i32>(2)? != 0,
        ))
    })?;
    let mut map: HashMap<String, Vec<(String, bool)>> = HashMap::new();
    for row in rows {
        let (widget_id, canvas_id, visible) = row?;
        map.entry(widget_id).or_default().push((canvas_id, visible));
    }
    Ok(map)
}

fn resolve_widget_canvas_id(
    placements: Option<&Vec<(String, bool)>>,
    canvas_filter: Option<&str>,
) -> Option<String> {
    if let Some(target_cid) = canvas_filter {
        if let Some(list) = placements {
            if list
                .iter()
                .any(|(cid, visible)| cid == target_cid && *visible)
            {
                return Some(target_cid.to_string());
            }
            return None;
        }
        return (target_cid == DEFAULT_CANVAS_ID).then(|| DEFAULT_CANVAS_ID.to_string());
    }

    if let Some(list) = placements {
        if let Some((cid, _)) = list.iter().find(|(_, visible)| *visible) {
            return Some(cid.clone());
        }
        if let Some((cid, _)) = list.first() {
            return Some(cid.clone());
        }
    }
    Some(DEFAULT_CANVAS_ID.to_string())
}

#[allow(clippy::too_many_arguments)]
fn collect_artifact_hits(
    conn: &Connection,
    canvas_names: &HashMap<String, String>,
    canvas_filter: Option<&str>,
    tokens: &[String],
    secret_plaintexts: &[String],
    limit: usize,
    resolve_graph: Option<GraphProjectionResolver<'_>>,
    out: &mut Vec<ScoredHit>,
) -> Result<(), StoreError> {
    let placements_map = load_widget_placements_map(conn)?;
    let mut stmt = conn.prepare(
        "SELECT w.id, w.manifest_json, w.view_html, w.updated_at, ws.state_json, ws.updated_at
         FROM widgets w
         LEFT JOIN widget_states ws ON ws.widget_id = w.id
         WHERE w.archived_at IS NULL
         ORDER BY COALESCE(ws.updated_at, w.updated_at) DESC, w.id ASC
         LIMIT ?1",
    )?;

    type WidgetSearchRow = (
        String,
        String,
        Option<String>,
        i64,
        Option<String>,
        Option<i64>,
    );

    let rows = stmt.query_map(params![MAX_WIDGETS_SCANNED as i64], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<i64>>(5)?,
        ))
    })?;

    let mut parsed_rows: Vec<WidgetSearchRow> = Vec::new();
    for row in rows {
        parsed_rows.push(row?);
    }

    let mut collected = 0usize;
    for (widget_id, manifest_json, view_html, widget_updated_at, state_json, state_updated_at) in
        parsed_rows
    {
        if collected >= limit {
            break;
        }
        let Ok(manifest) = serde_json::from_str::<WidgetManifest>(&manifest_json) else {
            continue;
        };
        let Some(ref artifact_meta) = manifest.artifact else {
            continue;
        };
        if artifact_meta.archived_at.is_some() {
            continue;
        }
        let Some(canvas_id) =
            resolve_widget_canvas_id(placements_map.get(&widget_id), canvas_filter)
        else {
            continue;
        };

        let state_val: Option<Value> = state_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());

        let raw_body = extract_artifact_searchable_text(
            conn,
            artifact_meta.kind,
            &artifact_meta.artifact_id,
            state_val.as_ref(),
            view_html.as_deref(),
            resolve_graph,
        )?;
        if raw_body.trim().is_empty() {
            continue;
        }

        // Fast pre-check before running regex-free redaction pass
        if !contains_all_tokens_fast(&raw_body, tokens) {
            continue;
        }

        let redacted_body = redact_sensitive_string(&raw_body, secret_plaintexts);
        let clean_body = collapse_whitespace(&redacted_body);
        if clean_body.is_empty() {
            continue;
        }

        let Some((score, snippet, match_ranges)) = snippet_and_ranges(&clean_body, tokens) else {
            continue;
        };

        let raw_title = resolve_artifact_title(
            state_val.as_ref(),
            &manifest.name,
            &artifact_meta.artifact_id,
        );
        let title = redact_sensitive_string(&raw_title, secret_plaintexts);
        let updated_at = state_updated_at
            .unwrap_or(widget_updated_at)
            .max(widget_updated_at);
        let canvas_name = resolve_canvas_name(canvas_names, &canvas_id);

        out.push(ScoredHit {
            score,
            hit: WorkspaceSearchHit {
                kind: WorkspaceSearchHitKind::Artifact,
                target_id: widget_id,
                canvas_id,
                canvas_name,
                title,
                artifact_kind: Some(artifact_meta.kind),
                snippet,
                match_ranges,
                updated_at,
                message_seq: None,
            },
        });
        collected += 1;
    }

    Ok(())
}

fn resolve_artifact_title(state: Option<&Value>, manifest_name: &str, artifact_id: &str) -> String {
    if let Some(title) = state
        .and_then(|v| v.get("title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return title.to_string();
    }
    let clean_name = manifest_name.trim();
    if !clean_name.is_empty() {
        return clean_name.to_string();
    }
    artifact_id.to_string()
}

fn extract_artifact_searchable_text(
    conn: &Connection,
    kind: WidgetArtifactKind,
    artifact_id: &str,
    state: Option<&Value>,
    view_html: Option<&str>,
    resolve_graph: Option<GraphProjectionResolver<'_>>,
) -> Result<String, StoreError> {
    let mut parts: Vec<String> = Vec::new();
    match kind {
        WidgetArtifactKind::Markdown => {
            if let Some(state_obj) = state.and_then(Value::as_object) {
                push_opt_str(&mut parts, state_obj.get("subtitle"));
                push_opt_str(&mut parts, state_obj.get("summary"));
                push_opt_str(&mut parts, state_obj.get("content"));
                if let Some(blocks) = state_obj.get("blocks").and_then(Value::as_array) {
                    for block_val in blocks {
                        if let Ok(block) = serde_json::from_value::<RichBlock>(block_val.clone()) {
                            extract_rich_block_text(&block, 0, &mut parts);
                        }
                    }
                }
            }
        }
        WidgetArtifactKind::Rich | WidgetArtifactKind::Pr => {
            if let Some(state_val) = state {
                extract_rich_state_text(state_val, &mut parts);
            }
        }
        WidgetArtifactKind::Graph => {
            if let Some(state_obj) = state.and_then(Value::as_object) {
                push_opt_str(&mut parts, state_obj.get("subtitle"));
                push_opt_str(&mut parts, state_obj.get("summary"));
            }
            if let Some(proj_val) = state
                .and_then(|v| v.get("graph"))
                .and_then(|g| g.get("projection"))
            {
                if let Ok(proj) = serde_json::from_value::<GraphProjection>(proj_val.clone()) {
                    extract_graph_projection_text(&proj, &mut parts);
                }
            } else if let Some(resolver) = resolve_graph {
                if let Some((active_branch, ops)) =
                    StateStore::load_graph_active_ops_with_conn(conn, artifact_id)?
                {
                    let proj = resolver(artifact_id, &active_branch, &ops);
                    extract_graph_projection_text(&proj, &mut parts);
                } else if let Some(graph_val) = state.and_then(|v| v.get("graph")) {
                    extract_fallback_graph_value_text(artifact_id, graph_val, resolver, &mut parts);
                }
            }
        }
        WidgetArtifactKind::Html => {
            if let Some(state_obj) = state.and_then(Value::as_object) {
                push_opt_str(&mut parts, state_obj.get("subtitle"));
                push_opt_str(&mut parts, state_obj.get("summary"));
            }
            if let Some(raw_html) = view_html {
                let stripped = strip_html_to_text(raw_html);
                if !stripped.is_empty() {
                    parts.push(stripped);
                }
            }
        }
    }

    Ok(join_parts_capped(&parts, MAX_EXTRACTED_TEXT_BYTES))
}

fn push_opt_str(out: &mut Vec<String>, value: Option<&Value>) {
    let Some(val) = value else {
        return;
    };
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    } else if let Some(n) = val.as_i64() {
        out.push(n.to_string());
    } else if let Some(n) = val.as_u64() {
        out.push(n.to_string());
    } else if let Some(n) = val.as_f64() {
        if n.is_finite() {
            out.push(n.to_string());
        }
    }
}

fn join_parts_capped(parts: &[String], max_bytes: usize) -> String {
    let mut out = String::new();
    for part in parts {
        let clean = part.trim();
        if clean.is_empty() {
            continue;
        }
        if !out.is_empty() {
            if out.len() + 1 >= max_bytes {
                break;
            }
            out.push(' ');
        }
        let remaining = max_bytes.saturating_sub(out.len());
        if clean.len() <= remaining {
            out.push_str(clean);
        } else {
            let cut = floor_char_boundary(clean, remaining);
            out.push_str(&clean[..cut]);
            break;
        }
    }
    out
}

fn floor_char_boundary(s: &str, max_bytes: usize) -> usize {
    if max_bytes >= s.len() {
        return s.len();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    end
}

fn extract_rich_state_text(state: &Value, out: &mut Vec<String>) {
    let Some(obj) = state.as_object() else {
        return;
    };
    push_opt_str(out, obj.get("subtitle"));
    push_opt_str(out, obj.get("summary"));
    push_opt_str(out, obj.get("footer"));
    push_opt_str(out, obj.get("branch"));
    push_opt_str(out, obj.get("base"));
    push_opt_str(out, obj.get("ci"));

    if let Some(metrics) = obj.get("metrics").and_then(Value::as_array) {
        for metric in metrics {
            if let Some(m) = metric.as_object() {
                push_opt_str(out, m.get("label"));
                push_opt_str(out, m.get("value"));
            }
        }
    }
    if let Some(items) = obj.get("items").and_then(Value::as_array) {
        for item in items {
            if let Some(s) = item.as_str() {
                push_opt_str(out, Some(&Value::String(s.to_string())));
            } else if let Some(m) = item.as_object() {
                push_opt_str(out, m.get("title"));
                push_opt_str(out, m.get("label"));
                push_opt_str(out, m.get("detail"));
            }
        }
    }
    if let Some(blocks) = obj.get("blocks").and_then(Value::as_array) {
        for block_val in blocks {
            if let Ok(block) = serde_json::from_value::<RichBlock>(block_val.clone()) {
                extract_rich_block_text(&block, 0, out);
            }
        }
    }
}

fn push_trimmed_str(out: &mut Vec<String>, value: Option<&str>) {
    if let Some(s) = value {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    }
}

fn push_scalar_value(out: &mut Vec<String>, value: Option<&RichScalarValue>) {
    match value {
        Some(RichScalarValue::String(s)) => push_trimmed_str(out, Some(s.as_str())),
        Some(RichScalarValue::Number(n)) if n.is_finite() => out.push(n.to_string()),
        _ => {}
    }
}

fn extract_rich_block_text(block: &RichBlock, depth: usize, out: &mut Vec<String>) {
    if depth > MAX_RICH_EXTRACT_DEPTH {
        return;
    }
    match block {
        RichBlock::Markdown(b) => {
            push_trimmed_str(out, Some(&b.content));
        }
        RichBlock::Callout(b) => {
            push_trimmed_str(out, Some(&b.title));
            push_trimmed_str(out, b.badge.as_deref());
            push_trimmed_str(out, b.detail.as_deref());
        }
        RichBlock::Kpi(b) => {
            push_trimmed_str(out, b.label.as_deref());
            push_scalar_value(out, b.value.as_ref());
            push_trimmed_str(out, b.unit.as_deref());
            push_trimmed_str(out, b.delta.as_deref());
            push_trimmed_str(out, b.hint.as_deref());
            if let Some(items) = b.items.as_deref() {
                for item in items {
                    push_trimmed_str(out, Some(&item.label));
                    push_scalar_value(out, Some(&item.value));
                    push_trimmed_str(out, item.unit.as_deref());
                    push_trimmed_str(out, item.delta.as_deref());
                    push_trimmed_str(out, item.hint.as_deref());
                }
            }
        }
        RichBlock::Progress(b) => {
            push_trimmed_str(out, Some(&b.label));
            push_trimmed_str(out, b.value_label.as_deref());
            push_trimmed_str(out, b.detail.as_deref());
        }
        RichBlock::Sparkline(b) => {
            push_trimmed_str(out, b.label.as_deref());
            push_trimmed_str(out, b.value_label.as_deref());
        }
        RichBlock::StatusGrid(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for item in &b.items {
                push_trimmed_str(out, Some(&item.label));
                push_trimmed_str(out, item.status.as_deref());
                push_trimmed_str(out, item.detail.as_deref());
            }
        }
        RichBlock::Table(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for col in &b.columns {
                push_trimmed_str(out, Some(&col.label));
            }
            for row in &b.rows {
                extract_table_row_text(row, out);
            }
        }
        RichBlock::Checklist(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for item in &b.items {
                push_trimmed_str(out, Some(&item.label));
                push_trimmed_str(out, item.meta.as_deref());
            }
        }
        RichBlock::Timeline(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for item in &b.items {
                push_trimmed_str(out, Some(&item.title));
                push_trimmed_str(out, item.time.as_deref());
                push_trimmed_str(out, item.detail.as_deref());
                push_trimmed_str(out, item.badge.as_deref());
            }
        }
        RichBlock::Log(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for entry in &b.entries {
                match entry {
                    RichLogEntry::String(s) => push_trimmed_str(out, Some(s.as_str())),
                    RichLogEntry::Object(obj) => {
                        push_trimmed_str(out, obj.time.as_deref());
                        push_trimmed_str(out, obj.level.as_deref());
                        push_trimmed_str(out, Some(&obj.message));
                    }
                }
            }
        }
        RichBlock::BarChart(b) => {
            push_trimmed_str(out, b.label.as_deref());
            push_trimmed_str(out, b.unit.as_deref());
            for item in &b.items {
                push_trimmed_str(out, Some(&item.label));
                push_trimmed_str(out, item.value_label.as_deref());
                push_trimmed_str(out, item.compare_label.as_deref());
                push_trimmed_str(out, item.hint.as_deref());
            }
        }
        RichBlock::Flow(b) => {
            push_trimmed_str(out, b.label.as_deref());
            for node in &b.nodes {
                push_trimmed_str(out, Some(&node.label));
                push_trimmed_str(out, node.sublabel.as_deref());
            }
            for edge in &b.edges {
                push_trimmed_str(out, edge.label.as_deref());
            }
        }
        RichBlock::Sketch(b) => {
            push_trimmed_str(out, b.title.as_deref());
            push_trimmed_str(out, b.subtitle.as_deref());
            for shape in &b.shapes {
                push_trimmed_str(out, shape.label.as_deref());
                push_trimmed_str(out, shape.text.as_deref());
            }
        }
        RichBlock::Image(b) => {
            push_trimmed_str(out, b.alt.as_deref());
            push_trimmed_str(out, b.caption.as_deref());
        }
        RichBlock::MediaCompare(b) => {
            push_trimmed_str(out, b.label.as_deref());
            if let Some(before) = &b.before {
                push_trimmed_str(out, before.label.as_deref());
            }
            if let Some(after) = &b.after {
                push_trimmed_str(out, after.label.as_deref());
            }
            if let Some(items) = b.items.as_deref() {
                for item in items {
                    push_trimmed_str(out, item.caption.as_deref());
                    push_trimmed_str(out, item.tag.as_deref());
                }
            }
        }
        RichBlock::Row(b) => {
            for child in &b.children {
                extract_rich_block_text(child, depth + 1, out);
            }
        }
        RichBlock::Grid(b) => {
            for child in &b.children {
                extract_rich_block_text(child, depth + 1, out);
            }
        }
        RichBlock::Tabs(b) => {
            for tab in &b.tabs {
                push_trimmed_str(out, Some(&tab.label));
                push_trimmed_str(out, tab.badge.as_deref());
                for child in &tab.blocks {
                    extract_rich_block_text(child, depth + 1, out);
                }
            }
        }
        RichBlock::Unknown { raw } => {
            if let Some(obj) = raw.as_object() {
                push_opt_str(out, obj.get("title"));
                push_opt_str(out, obj.get("label"));
                push_opt_str(out, obj.get("text"));
                push_opt_str(out, obj.get("content"));
            }
        }
    }
}

fn extract_table_row_text(row: &RichTableRow, out: &mut Vec<String>) {
    match row {
        RichTableRow::Array(cells) => {
            for cell in cells.iter().flatten() {
                extract_table_cell_text(cell, out);
            }
        }
        RichTableRow::Map(map) => {
            for cell in map.values().flatten() {
                extract_table_cell_text(cell, out);
            }
        }
    }
}

fn extract_table_cell_text(cell: &RichTableCellValue, out: &mut Vec<String>) {
    match cell {
        RichTableCellValue::Bool(_) => {}
        RichTableCellValue::Number(n) => {
            if n.is_finite() {
                out.push(n.to_string());
            }
        }
        RichTableCellValue::String(s) => push_trimmed_str(out, Some(s.as_str())),
        RichTableCellValue::Object(obj) => push_scalar_value(out, Some(&obj.text)),
    }
}

fn extract_graph_projection_text(projection: &GraphProjection, out: &mut Vec<String>) {
    for group in &projection.groups {
        out.push(group.title.clone());
    }
    for node in &projection.nodes {
        out.push(node.title.clone());
        if let Some(ref summary) = node.summary {
            out.push(summary.clone());
        }
        if let Some(ref evidence) = node.evidence {
            out.push(evidence.clone());
        }
        if let Some(ref file_ref) = node.file_ref {
            out.push(file_ref.clone());
        }
        for tag in &node.tags {
            out.push(tag.clone());
        }
        for block in &node.blocks {
            extract_rich_block_text(block, 0, out);
        }
    }
    for edge in &projection.edges {
        if let Some(ref label) = edge.label {
            out.push(label.clone());
        }
    }
    for milestone in &projection.milestones {
        out.push(milestone.title.clone());
        if let Some(ref summary) = milestone.summary {
            out.push(summary.clone());
        }
    }
}

fn extract_fallback_graph_value_text(
    artifact_id: &str,
    graph_val: &Value,
    resolver: GraphProjectionResolver<'_>,
    out: &mut Vec<String>,
) {
    if let Some(proj_val) = graph_val.get("projection") {
        if let Ok(proj) = serde_json::from_value::<GraphProjection>(proj_val.clone()) {
            extract_graph_projection_text(&proj, out);
            return;
        }
    }
    let active_branch = graph_val
        .get("activeBranchId")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_GRAPH_BRANCH_ID);
    if let Some(ops_val) = graph_val
        .get("opsByBranch")
        .and_then(|m| m.get(active_branch))
        .cloned()
    {
        if let Ok(ops) = serde_json::from_value::<Vec<GraphOpRecord>>(ops_val) {
            let proj = resolver(artifact_id, active_branch, &ops);
            extract_graph_projection_text(&proj, out);
        }
    }
}

fn strip_html_to_text(raw_html: &str) -> String {
    let cap = floor_char_boundary(raw_html, MAX_HTML_INPUT_BYTES);
    let html = &raw_html[..cap];
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();

    let mut out = String::with_capacity(html.len().min(4096));
    let mut i = 0usize;
    while i < html.len() {
        if bytes[i] == b'<' {
            if lower[i..].starts_with("<!--") {
                if let Some(end_rel) = lower[i + 4..].find("-->") {
                    i += 4 + end_rel + 3;
                } else {
                    break;
                }
                out.push(' ');
                continue;
            }
            if let Some(skip_tag) = match_ignored_html_block(&lower[i..]) {
                let close_needle = format!("</{skip_tag}");
                if let Some(gt_rel) = html[i..].find('>') {
                    let after_open = i + gt_rel + 1;
                    if let Some(close_rel) = lower[after_open..].find(&close_needle) {
                        let close_start = after_open + close_rel;
                        if let Some(close_gt) = html[close_start..].find('>') {
                            i = close_start + close_gt + 1;
                            out.push(' ');
                            continue;
                        }
                    }
                    break;
                }
            }
            if let Some(gt_rel) = html[i..].find('>') {
                i += gt_rel + 1;
                out.push(' ');
                continue;
            }
            break;
        }

        let rest = &html[i..];
        let next_tag = rest.find('<').unwrap_or(rest.len());
        out.push_str(&rest[..next_tag]);
        i += next_tag;
        if out.len() >= MAX_EXTRACTED_TEXT_BYTES {
            break;
        }
    }

    let decoded = decode_common_html_entities(&out);
    collapse_whitespace(&decoded)
}

fn match_ignored_html_block(lower_slice: &str) -> Option<&'static str> {
    for tag in ["script", "style", "noscript"] {
        if let Some(after) = lower_slice
            .strip_prefix('<')
            .and_then(|s| s.strip_prefix(tag))
        {
            let next = after.as_bytes().first().copied();
            if matches!(next, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
                return Some(tag);
            }
        }
    }
    None
}

fn decode_common_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

fn collect_session_hits(
    conn: &Connection,
    canvas_names: &HashMap<String, String>,
    canvas_filter: Option<&str>,
    tokens: &[String],
    secret_plaintexts: &[String],
    limit: usize,
    out: &mut Vec<ScoredHit>,
) -> Result<(), StoreError> {
    let sessions: Vec<(String, String, String, String, i64)> = match canvas_filter {
        Some(cid) => {
            let mut stmt = conn.prepare(
                "SELECT session_id, canvas_id, title, cwd, updated_at
                 FROM acp_sessions
                 WHERE archived = 0
                   AND archived_at IS NULL
                   AND (visible = 1 OR session_id = 'acp-drawer')
                   AND session_id NOT LIKE 'acp-observer-%'
                   AND canvas_id = ?1
                 ORDER BY updated_at DESC, session_id ASC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![cid, MAX_SESSIONS_SCANNED as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row?);
            }
            list
        }
        None => {
            let mut stmt = conn.prepare(
                "SELECT session_id, canvas_id, title, cwd, updated_at
                 FROM acp_sessions
                 WHERE archived = 0
                   AND archived_at IS NULL
                   AND (visible = 1 OR session_id = 'acp-drawer')
                   AND session_id NOT LIKE 'acp-observer-%'
                 ORDER BY updated_at DESC, session_id ASC
                 LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![MAX_SESSIONS_SCANNED as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row?);
            }
            list
        }
    };

    if sessions.is_empty() {
        return Ok(());
    }

    let like_patterns = safe_sql_like_patterns(tokens);
    let per_session_scan_limit: i64 =
        if like_patterns.is_empty() || tokens_overlap_json_keys(tokens) {
            1000
        } else {
            40
        };

    let mut sql = String::from(
        "SELECT seq, item_json, ts
         FROM acp_timeline_items
         WHERE session_id = ?1
           AND kind IN ('user', 'assistant')",
    );
    for idx in 0..like_patterns.len() {
        sql.push_str(&format!(" AND item_json LIKE ?{} ESCAPE '\\'", idx + 2));
    }
    let limit_param_idx = like_patterns.len() + 2;
    sql.push_str(&format!(" ORDER BY seq DESC LIMIT ?{limit_param_idx}"));

    let mut stmt = conn.prepare(&sql)?;
    let mut total_session_hits = 0usize;

    for (session_id, canvas_id, raw_title, cwd, session_updated_at) in sessions {
        if total_session_hits >= limit {
            break;
        }
        if is_acp_observer_session_id(&session_id) {
            continue;
        }

        let mut sql_params: Vec<SqlValue> = Vec::with_capacity(like_patterns.len() + 2);
        sql_params.push(SqlValue::Text(session_id.clone()));
        for pat in &like_patterns {
            sql_params.push(SqlValue::Text(pat.clone()));
        }
        sql_params.push(SqlValue::Integer(per_session_scan_limit));

        let rows = stmt.query_map(rusqlite::params_from_iter(sql_params), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;

        let mut session_candidates: Vec<(u64, i64, ScoredHit)> = Vec::new();
        let resolved_title = resolve_session_title(&session_id, &raw_title, &cwd);
        let title = redact_sensitive_string(&resolved_title, secret_plaintexts);
        let target_canvas_id = if canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID.to_string()
        } else {
            canvas_id
        };
        let canvas_name = resolve_canvas_name(canvas_names, &target_canvas_id);

        for row in rows {
            let (seq_i64, item_json, ts) = row?;
            let Ok(seq) = u64::try_from(seq_i64) else {
                continue;
            };
            let Ok(item_val) = serde_json::from_str::<Value>(&item_json) else {
                continue;
            };
            let Some(raw_text) = item_val.get("text").and_then(Value::as_str) else {
                continue;
            };
            if raw_text.trim().is_empty() || !contains_all_tokens_fast(raw_text, tokens) {
                continue;
            }

            let redacted_text = redact_sensitive_string(raw_text, secret_plaintexts);
            let clean_text = collapse_whitespace(&redacted_text);
            if clean_text.is_empty() {
                continue;
            }

            let Some((score, snippet, match_ranges)) = snippet_and_ranges(&clean_text, tokens)
            else {
                continue;
            };

            let updated_at = ts.max(session_updated_at);
            session_candidates.push((
                seq,
                ts,
                ScoredHit {
                    score,
                    hit: WorkspaceSearchHit {
                        kind: WorkspaceSearchHitKind::Session,
                        target_id: session_id.clone(),
                        canvas_id: target_canvas_id.clone(),
                        canvas_name: canvas_name.clone(),
                        title: title.clone(),
                        artifact_kind: None,
                        snippet,
                        match_ranges,
                        updated_at,
                        message_seq: Some(seq),
                    },
                },
            ));
        }

        if session_candidates.is_empty() {
            continue;
        }

        session_candidates.sort_by(|a, b| {
            b.2.score
                .cmp(&a.2.score)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| b.0.cmp(&a.0))
        });

        for (_, _, candidate) in session_candidates.into_iter().take(MAX_HITS_PER_SESSION) {
            out.push(candidate);
            total_session_hits += 1;
            if total_session_hits >= limit {
                break;
            }
        }
    }

    Ok(())
}

fn resolve_session_title(session_id: &str, title: &str, cwd: &str) -> String {
    let clean_title = title.trim();
    if !clean_title.is_empty() {
        return clean_title.to_string();
    }
    if session_id == ACP_DRAWER_SESSION_ID {
        return "AI 助手".to_string();
    }
    let clean_cwd = cwd.trim().trim_end_matches(['/', '\\']);
    if let Some(last) = clean_cwd
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
    {
        return last.to_string();
    }
    session_id.to_string()
}

fn safe_sql_like_patterns(tokens: &[String]) -> Vec<String> {
    let mut patterns = Vec::new();
    for token in tokens {
        if token.contains('"') || token.contains('\\') {
            continue;
        }
        // Only push down tokens that are ASCII or uncased Unicode (e.g. CJK, digits) so
        // SQLite's ASCII-only LIKE never misses cased non-ASCII letters like `É` / `é`.
        let safe_for_sqlite_like = token.chars().all(|c| {
            c.is_ascii()
                || (c.to_lowercase().next() == Some(c) && c.to_uppercase().next() == Some(c))
        });
        if !safe_for_sqlite_like {
            continue;
        }
        let mut escaped = String::with_capacity(token.len() + 4);
        escaped.push('%');
        for ch in token.chars() {
            if matches!(ch, '%' | '_' | '\\') {
                escaped.push('\\');
            }
            escaped.push(ch);
        }
        escaped.push('%');
        patterns.push(escaped);
    }
    patterns
}

fn tokens_overlap_json_keys(tokens: &[String]) -> bool {
    const JSON_KEYS: &[&str] = &[
        "id",
        "seq",
        "kind",
        "text",
        "ts",
        "user",
        "assistant",
        "attachments",
        "source",
    ];
    tokens.iter().any(|t| {
        let low = t.to_ascii_lowercase();
        JSON_KEYS.iter().any(|k| k.contains(low.as_str()))
    })
}

fn contains_all_tokens_fast(haystack: &str, tokens: &[String]) -> bool {
    let all_ascii = tokens.iter().all(|t| t.is_ascii());
    if all_ascii {
        return tokens
            .iter()
            .all(|token| contains_ascii_ignore_case(haystack.as_bytes(), token.as_bytes()));
    }
    let lower_haystack = haystack.to_lowercase();
    tokens
        .iter()
        .all(|token| lower_haystack.contains(&token.to_lowercase()))
}

fn contains_ascii_ignore_case(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    if needle.len() > haystack.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle))
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::with_capacity(input.len().min(4096));
    let mut prev_space = true;
    for ch in input.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if prev_space && out.ends_with(' ') {
        out.pop();
    }
    out
}

/// Case-insensitive multi-token matcher returning `(relevance_score, snippet, utf16_match_ranges)`.
/// Strictly slices `text` on valid UTF-8 `char_indices` boundaries.
fn snippet_and_ranges(
    text: &str,
    tokens: &[String],
) -> Option<(u32, String, Vec<WorkspaceSearchMatchRange>)> {
    let occurrences = find_token_occurrences(text, tokens)?;
    let (anchor_start, anchor_end) = occurrences[0];

    let window_start = retreat_chars(text, anchor_start, SNIPPET_CONTEXT_BEFORE_CHARS);
    let after_end = advance_chars(text, anchor_end, SNIPPET_CONTEXT_AFTER_CHARS);
    let max_window_end = advance_chars(text, window_start, SNIPPET_MAX_CHARS);
    let window_end = after_end
        .min(max_window_end)
        .max(anchor_end.min(text.len()));
    let window_end = floor_char_boundary(text, window_end).max(window_start);

    let has_prefix = window_start > 0;
    let has_suffix = window_end < text.len();

    let mut snippet = String::with_capacity((window_end - window_start) + 6);
    if has_prefix {
        snippet.push('…');
    }
    snippet.push_str(&text[window_start..window_end]);
    if has_suffix {
        snippet.push('…');
    }

    let snippet_occurrences = find_snippet_highlight_spans(&snippet, tokens);
    let match_ranges = byte_spans_to_utf16_ranges(&snippet, &snippet_occurrences);
    if match_ranges.is_empty() {
        return None;
    }

    let mut score: u32 = 100;
    if tokens.len() > 1 {
        score += (tokens.len() as u32) * 15;
    }
    if match_ranges.len() >= tokens.len() {
        score += 30;
    }
    if anchor_start < 40 {
        score += 10;
    }

    Some((score, snippet, match_ranges))
}

fn find_token_occurrences(text: &str, tokens: &[String]) -> Option<Vec<(usize, usize)>> {
    let (lower_chars, orig_spans) = lower_char_map(text);
    if lower_chars.is_empty() {
        return None;
    }

    let mut all_hits: Vec<(usize, usize)> = Vec::new();
    for token in tokens {
        let needle: Vec<char> = token.to_lowercase().chars().collect();
        if needle.is_empty() {
            continue;
        }
        let mut found_for_token = false;
        let mut i = 0usize;
        while i + needle.len() <= lower_chars.len() {
            if lower_chars[i..i + needle.len()] == needle[..] {
                let b_start = orig_spans[i].0;
                let b_end = orig_spans[i + needle.len() - 1].1;
                all_hits.push((b_start, b_end));
                found_for_token = true;
                i += needle.len();
            } else {
                i += 1;
            }
        }
        if !found_for_token {
            return None;
        }
    }

    if all_hits.is_empty() {
        return None;
    }
    all_hits.sort_by_key(|(s, e)| (*s, *e));
    Some(all_hits)
}

fn find_snippet_highlight_spans(snippet: &str, tokens: &[String]) -> Vec<(usize, usize)> {
    let (lower_chars, orig_spans) = lower_char_map(snippet);
    if lower_chars.is_empty() {
        return Vec::new();
    }

    let mut raw_spans: Vec<(usize, usize)> = Vec::new();
    for token in tokens {
        let needle: Vec<char> = token.to_lowercase().chars().collect();
        if needle.is_empty() {
            continue;
        }
        let mut i = 0usize;
        while i + needle.len() <= lower_chars.len() {
            if lower_chars[i..i + needle.len()] == needle[..] {
                let b_start = orig_spans[i].0;
                let b_end = orig_spans[i + needle.len() - 1].1;
                raw_spans.push((b_start, b_end));
                i += needle.len();
            } else {
                i += 1;
            }
        }
    }

    merge_byte_spans(raw_spans)
}

fn lower_char_map(text: &str) -> (Vec<char>, Vec<(usize, usize)>) {
    let mut lower_chars = Vec::with_capacity(text.len());
    let mut orig_spans = Vec::with_capacity(text.len());
    for (byte_start, ch) in text.char_indices() {
        let byte_end = byte_start + ch.len_utf8();
        for lc in ch.to_lowercase() {
            lower_chars.push(lc);
            orig_spans.push((byte_start, byte_end));
        }
    }
    (lower_chars, orig_spans)
}

fn merge_byte_spans(mut spans: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    if spans.is_empty() {
        return spans;
    }
    spans.sort_by_key(|(s, e)| (*s, *e));
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        if start >= end {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

fn byte_spans_to_utf16_ranges(
    snippet: &str,
    spans: &[(usize, usize)],
) -> Vec<WorkspaceSearchMatchRange> {
    let mut ranges = Vec::with_capacity(spans.len());
    let mut last_byte = 0usize;
    let mut utf16_cursor = 0usize;
    for &(b_start, b_end) in spans {
        if b_start < last_byte
            || b_start >= b_end
            || b_end > snippet.len()
            || !snippet.is_char_boundary(b_start)
            || !snippet.is_char_boundary(b_end)
        {
            continue;
        }
        utf16_cursor += snippet[last_byte..b_start].encode_utf16().count();
        let start = utf16_cursor;
        let len_u16 = snippet[b_start..b_end].encode_utf16().count();
        utf16_cursor += len_u16;
        last_byte = b_end;
        ranges.push(WorkspaceSearchMatchRange {
            start,
            end: start + len_u16,
        });
    }
    ranges
}

fn retreat_chars(text: &str, from_byte: usize, count: usize) -> usize {
    let safe_from = floor_char_boundary(text, from_byte);
    if count == 0 || safe_from == 0 {
        return safe_from;
    }
    let mut remaining = count;
    let mut pos = safe_from;
    for (idx, _) in text[..safe_from].char_indices().rev() {
        pos = idx;
        remaining -= 1;
        if remaining == 0 {
            break;
        }
    }
    pos
}

fn advance_chars(text: &str, from_byte: usize, count: usize) -> usize {
    let safe_from = floor_char_boundary(text, from_byte);
    if count == 0 || safe_from >= text.len() {
        return safe_from;
    }
    let mut seen = 0usize;
    for (rel_idx, ch) in text[safe_from..].char_indices() {
        seen += 1;
        if seen == count {
            return safe_from + rel_idx + ch.len_utf8();
        }
    }
    text.len()
}
