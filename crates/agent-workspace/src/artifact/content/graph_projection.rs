use hub_contracts::blocks::RichBlock;
use hub_contracts::graph::{
    GraphArtifactSnapshot, GraphBranchMeta, GraphEdge, GraphEdgeKind, GraphGroup, GraphMilestone,
    GraphNode, GraphNodeHistoryEntry, GraphNodeStatus, GraphOp, GraphOpRecord, GraphProjection,
    DEFAULT_GRAPH_BRANCH_ID,
};
use std::collections::HashMap;

/// Deterministic edge ID when `add_edge.id` is omitted.
pub fn derive_graph_edge_id(from: &str, to: &str, kind: GraphEdgeKind) -> String {
    format!("edge:{from}->{to}:{}", kind.as_str())
}

/// Pure deterministic projection of an ordered sequence of `GraphOpRecord`s up to optional `up_to_seq`.
pub fn project_graph_ops(
    artifact_id: &str,
    branch_id: &str,
    all_branch_ops: &[GraphOpRecord],
    up_to_seq: Option<u64>,
) -> GraphProjection {
    let total_steps = all_branch_ops.last().map_or(0, |r| r.seq);
    let cutoff = up_to_seq.unwrap_or(total_steps);

    let mut group_order: Vec<String> = Vec::new();
    let mut group_map: HashMap<String, GraphGroup> = HashMap::new();
    let mut node_order: Vec<String> = Vec::new();
    let mut node_map: HashMap<String, GraphNode> = HashMap::new();
    let mut edge_order: Vec<String> = Vec::new();
    let mut edge_map: HashMap<String, GraphEdge> = HashMap::new();
    let mut milestones: Vec<GraphMilestone> = Vec::new();

    let mut last_step: Option<GraphOpRecord> = None;
    let mut changed_node_ids: Vec<String> = Vec::new();
    let mut changed_edge_ids: Vec<String> = Vec::new();
    let mut changed_group_ids: Vec<String> = Vec::new();
    let mut applied_seq: u64 = 0;

    for record in all_branch_ops {
        if record.seq > cutoff {
            break;
        }
        applied_seq = record.seq;
        changed_node_ids.clear();
        changed_edge_ids.clear();
        changed_group_ids.clear();
        last_step = Some(record.clone());

        match &record.op {
            GraphOp::UpsertGroup { id, title, tone } => {
                if let Some(existing) = group_map.get_mut(id) {
                    existing.title = title.clone();
                    if tone.is_some() {
                        existing.tone = tone.clone();
                    }
                    existing.updated_seq = record.seq;
                } else {
                    group_order.push(id.clone());
                    group_map.insert(
                        id.clone(),
                        GraphGroup {
                            id: id.clone(),
                            title: title.clone(),
                            tone: tone.clone(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                        },
                    );
                }
                changed_group_ids.push(id.clone());
            }
            GraphOp::AddNode {
                id,
                title,
                summary,
                status,
                group_id,
                evidence,
                file_ref,
                url,
                session_id,
                tags,
                blocks,
            } => {
                let hist_entry = GraphNodeHistoryEntry {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    status: Some(*status),
                    title: Some(title.clone()),
                    summary: summary.clone(),
                    evidence: evidence.clone(),
                    reason: None,
                    actor: record.actor.clone(),
                    note: record.note.clone(),
                    blocks: (!blocks.is_empty()).then(|| blocks.clone()),
                };
                if let Some(existing) = node_map.get_mut(id) {
                    existing.title = title.clone();
                    if summary.is_some() {
                        existing.summary = summary.clone();
                    }
                    existing.status = *status;
                    if group_id.is_some() {
                        existing.group_id = group_id.clone();
                    }
                    if evidence.is_some() {
                        existing.evidence = evidence.clone();
                    }
                    if file_ref.is_some() {
                        existing.file_ref = file_ref.clone();
                    }
                    if url.is_some() {
                        existing.url = url.clone();
                    }
                    if session_id.is_some() {
                        existing.session_id = session_id.clone();
                    }
                    if !tags.is_empty() {
                        existing.tags = tags.clone();
                    }
                    if !blocks.is_empty() {
                        existing.blocks = blocks.clone();
                    }
                    existing.updated_seq = record.seq;
                    existing.history.push(hist_entry);
                } else {
                    node_order.push(id.clone());
                    node_map.insert(
                        id.clone(),
                        GraphNode {
                            id: id.clone(),
                            title: title.clone(),
                            summary: summary.clone(),
                            status: *status,
                            group_id: group_id.clone(),
                            evidence: evidence.clone(),
                            file_ref: file_ref.clone(),
                            url: url.clone(),
                            session_id: session_id.clone().or_else(|| record.session_id.clone()),
                            tags: tags.clone(),
                            blocks: blocks.clone(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                            history: vec![hist_entry],
                        },
                    );
                }
                changed_node_ids.push(id.clone());
            }
            GraphOp::UpdateNode {
                id,
                title,
                summary,
                status,
                group_id,
                evidence,
                file_ref,
                url,
                reason,
                blocks,
            } => {
                let hist_entry = GraphNodeHistoryEntry {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    status: *status,
                    title: title.clone(),
                    summary: summary.clone(),
                    evidence: evidence.clone(),
                    reason: reason.clone(),
                    actor: record.actor.clone(),
                    note: record.note.clone(),
                    blocks: blocks.clone(),
                };
                if let Some(existing) = node_map.get_mut(id) {
                    if let Some(t) = title {
                        existing.title = t.clone();
                    }
                    if let Some(s) = summary {
                        existing.summary = Some(s.clone());
                    }
                    if let Some(st) = status {
                        existing.status = *st;
                    }
                    if let Some(gid) = group_id {
                        existing.group_id = Some(gid.clone());
                    }
                    if let Some(ev) = evidence {
                        existing.evidence = Some(ev.clone());
                    }
                    if let Some(fr) = file_ref {
                        existing.file_ref = Some(fr.clone());
                    }
                    if let Some(u) = url {
                        existing.url = Some(u.clone());
                    }
                    if let Some(b) = blocks {
                        existing.blocks = b.clone();
                    }
                    existing.updated_seq = record.seq;
                    existing.history.push(hist_entry);
                } else {
                    node_order.push(id.clone());
                    node_map.insert(
                        id.clone(),
                        GraphNode {
                            id: id.clone(),
                            title: title.clone().unwrap_or_else(|| id.clone()),
                            summary: summary.clone(),
                            status: status.unwrap_or(GraphNodeStatus::Exploring),
                            group_id: group_id.clone(),
                            evidence: evidence.clone(),
                            file_ref: file_ref.clone(),
                            url: url.clone(),
                            session_id: record.session_id.clone(),
                            tags: Vec::new(),
                            blocks: blocks.clone().unwrap_or_default(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                            history: vec![hist_entry],
                        },
                    );
                }
                changed_node_ids.push(id.clone());
            }
            GraphOp::AddEdge {
                id,
                from,
                to,
                kind,
                label,
            } => {
                let edge_id = id
                    .clone()
                    .unwrap_or_else(|| derive_graph_edge_id(from, to, *kind));
                if let Some(existing) = edge_map.get_mut(&edge_id) {
                    existing.from = from.clone();
                    existing.to = to.clone();
                    existing.kind = *kind;
                    if label.is_some() {
                        existing.label = label.clone();
                    }
                } else {
                    edge_order.push(edge_id.clone());
                    edge_map.insert(
                        edge_id.clone(),
                        GraphEdge {
                            id: edge_id.clone(),
                            from: from.clone(),
                            to: to.clone(),
                            kind: *kind,
                            label: label.clone(),
                            created_seq: record.seq,
                        },
                    );
                }
                changed_edge_ids.push(edge_id);
            }
            GraphOp::MarkMilestone { title, summary } => {
                milestones.push(GraphMilestone {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    title: title.clone(),
                    summary: summary.clone(),
                    actor: record.actor.clone(),
                });
            }
        }
    }

    let groups = group_order
        .into_iter()
        .filter_map(|id| group_map.remove(&id))
        .collect();
    let nodes = node_order
        .into_iter()
        .filter_map(|id| node_map.remove(&id))
        .collect();
    let edges = edge_order
        .into_iter()
        .filter_map(|id| edge_map.remove(&id))
        .collect();

    GraphProjection {
        artifact_id: artifact_id.to_string(),
        branch_id: branch_id.to_string(),
        step_seq: applied_seq,
        total_steps,
        groups,
        nodes,
        edges,
        milestones,
        last_step,
        changed_node_ids,
        changed_edge_ids,
        changed_group_ids,
    }
}

/// Build a compact, strictly-truncated context snapshot for a forked ACP session.
/// Contains ONLY facts projected up to `Step K` (`<= from_seq`) and NEVER includes
/// any ops, nodes, or conclusions from `seq > from_seq`.
pub fn build_truncated_fork_context(
    projection: &GraphProjection,
    new_branch: &GraphBranchMeta,
    focus_node_id: Option<&str>,
    user_direction: &str,
) -> String {
    let from_branch = new_branch
        .forked_from_branch
        .as_deref()
        .unwrap_or(DEFAULT_GRAPH_BRANCH_ID);
    let from_seq = new_branch.forked_from_seq.unwrap_or(projection.step_seq);

    let mut lines: Vec<String> = Vec::new();
    lines.push(format!(
        "[Living Graph Fork Snapshot — artifactId: {} | branchId: {} | forked from {} @ Step {}]",
        projection.artifact_id, new_branch.branch_id, from_branch, from_seq
    ));
    lines.push(format!("Branch title: {}", new_branch.title));
    if let Some(focus_id) = focus_node_id {
        if let Some(node) = projection.nodes.iter().find(|n| n.id == focus_id) {
            lines.push(format!(
                "Focus node: {} ({}) [status: {}]",
                node.title,
                node.id,
                node.status.as_str()
            ));
        }
    }

    if !projection.groups.is_empty() {
        let group_list: Vec<String> = projection
            .groups
            .iter()
            .map(|g| format!("{} ({})", g.title, g.id))
            .collect();
        lines.push(format!("Groups: {}", group_list.join(", ")));
    }

    let mut active_nodes = Vec::new();
    let mut rejected_nodes = Vec::new();
    for node in &projection.nodes {
        let mut desc = format!(
            "- [{}] {} (`{}`)",
            node.status.as_str(),
            node.title,
            node.id
        );
        if let Some(ref s) = node.summary {
            desc.push_str(&format!(": {s}"));
        }
        if let Some(ref ev) = node.evidence {
            desc.push_str(&format!(" | evidence: {ev}"));
        }
        if let Some(ref fr) = node.file_ref {
            desc.push_str(&format!(" | ref: {fr}"));
        }
        if !node.blocks.is_empty() {
            let types: Vec<&str> = node.blocks.iter().map(RichBlock::block_type).collect();
            desc.push_str(&format!(
                " | blocks: {} ({})",
                node.blocks.len(),
                types.join(", ")
            ));
        }
        if node.status == GraphNodeStatus::Rejected {
            let reason = node.history.iter().rev().find_map(|h| h.reason.as_deref());
            if let Some(r) = reason {
                desc.push_str(&format!(" | rejected reason: {r}"));
            }
            rejected_nodes.push(desc);
        } else {
            active_nodes.push(desc);
        }
    }

    if !active_nodes.is_empty() {
        lines.push(format!("Known nodes up to Step {from_seq}:"));
        lines.extend(active_nodes);
    }
    if !rejected_nodes.is_empty() {
        lines.push(format!(
            "Already ruled-out / rejected paths up to Step {from_seq}:"
        ));
        lines.extend(rejected_nodes);
    }

    if !projection.edges.is_empty() {
        lines.push("Known relations:".into());
        for edge in &projection.edges {
            let label = edge
                .label
                .as_deref()
                .map(|l| format!(" ({l})"))
                .unwrap_or_default();
            lines.push(format!(
                "- {} --[{}]--> {}{}",
                edge.from,
                edge.kind.as_str(),
                edge.to,
                label
            ));
        }
    }

    if !projection.milestones.is_empty() {
        lines.push("Milestones:".into());
        for ms in &projection.milestones {
            lines.push(format!("- Step {}: {}", ms.seq, ms.title));
        }
    }

    lines.push(format!(
        "Instruction: Continue exploring this forked direction from Step {from_seq} (do not assume any unverified conclusions beyond Step {from_seq}). Append incremental updates to the graph using MCP tool `canvas_graph_patch` with artifactId=\"{}\" and branchId=\"{}\".",
        projection.artifact_id, new_branch.branch_id
    ));
    let clean_dir = user_direction.trim();
    if !clean_dir.is_empty() {
        lines.push(format!("New branch goal: {clean_dir}"));
    }

    lines.join("\n")
}

/// Build the persisted widget state JSON envelope for a Living Graph artifact card.
pub fn build_graph_widget_state(
    title: &str,
    summary: Option<&str>,
    source_path: Option<&str>,
    snapshot: &GraphArtifactSnapshot,
) -> serde_json::Value {
    let mut state = serde_json::Map::new();
    state.insert("title".into(), serde_json::json!(title));
    if let Some(sub) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        state.insert("subtitle".into(), serde_json::json!(sub));
    }
    state.insert("badge".into(), serde_json::json!("GRAPH"));
    state.insert("badgeTone".into(), serde_json::json!("accent"));
    state.insert(
        "graph".into(),
        serde_json::to_value(snapshot).unwrap_or(serde_json::Value::Null),
    );
    if let Some(path) = source_path.map(str::trim).filter(|s| !s.is_empty()) {
        state.insert("footer".into(), serde_json::json!(path));
    }
    serde_json::Value::Object(state)
}
