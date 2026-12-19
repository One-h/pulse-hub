use crate::acp::{detect_available_agents, AcpSessionPool, AcpSpawnParams};
use crate::artifact::content::{
    build_graph_widget_state, build_truncated_fork_context,
    collect_sketch_layout_warnings_in_blocks, derive_graph_edge_id, project_graph_ops,
    sanitize_artifact_slug, ARTIFACT_WIDGET_ID_PREFIX, MAX_SKETCH_LAYOUT_WARNINGS,
};
use crate::artifact::error::ArtifactServiceError;
use core_bus::{expand_tilde_path, normalize_engine_id, EventBus};
use hub_app::Origin;
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::events::{HubEvent, HubGraphPatchedPayload};
use hub_contracts::graph::{
    validate_graph_branch_id, validate_graph_identifier, GraphArtifactSnapshot, GraphBranchMeta,
    GraphForkResult, GraphOp, GraphOpRecord, GraphProjection, DEFAULT_GRAPH_BRANCH_ID,
    MAX_GRAPH_ID_LEN,
};
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use widget_pkg::WidgetPackage;

#[derive(Debug, Clone)]
pub struct ArtifactGraphForkParams {
    pub artifact_id: String,
    pub from_branch: String,
    pub from_seq: u64,
    pub focus_node_id: Option<String>,
    pub title: String,
    pub engine: Option<String>,
    pub prompt: String,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GraphPatchInput {
    pub raw_artifact_id: String,
    pub branch_id: String,
    pub caller_is_observer: bool,
    pub caller_session_id: Option<String>,
    pub explicit_session_id: Option<String>,
    pub explicit_actor: Option<String>,
    pub note: Option<String>,
    pub ops: Vec<GraphOp>,
    pub origin: Origin,
}

#[derive(Debug, Clone)]
pub struct GraphPatchOutcome {
    pub widget_id: String,
    pub artifact_id: String,
    pub branch_id: String,
    pub start_seq: u64,
    pub end_seq: u64,
    pub total_steps: u64,
    pub changed_node_ids: Vec<String>,
    pub changed_edge_ids: Vec<String>,
    pub changed_group_ids: Vec<String>,
    pub layout_warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct GraphMcpReadOutcome {
    pub artifact_id: String,
    pub widget_id: String,
    pub branch_id: String,
    pub branches: Vec<GraphBranchMeta>,
    pub projection: GraphProjection,
    pub ops: Option<Vec<GraphOpRecord>>,
}

/// Application service orchestrating Living Graph artifacts: resolution, branching/forking,
/// incremental patching, step projection, and MCP/Tauri reads.
#[derive(Clone)]
pub struct GraphService {
    store: StateStore,
    bus: EventBus,
    acp_pool: Arc<AcpSessionPool>,
}

impl GraphService {
    pub fn new(store: StateStore, bus: EventBus, acp_pool: Arc<AcpSessionPool>) -> Self {
        Self {
            store,
            bus,
            acp_pool,
        }
    }

    pub fn resolve_widget(
        &self,
        raw_artifact_id: &str,
    ) -> Result<(String, WidgetPackage), ArtifactServiceError> {
        resolve_graph_artifact_widget(&self.store, raw_artifact_id)
    }

    pub fn read_snapshot(
        &self,
        artifact_id: &str,
        branch_id: Option<&str>,
        up_to_seq: Option<u64>,
    ) -> Result<GraphArtifactSnapshot, ArtifactServiceError> {
        let (canonical_id, _pkg) = self.resolve_widget(artifact_id)?;
        let validated_branch = match branch_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => Some(validate_graph_branch_id(raw)?),
            None => None,
        };
        let mut snapshot =
            load_graph_snapshot_via_ops(&self.store, &canonical_id, validated_branch.as_deref())?;
        if let Some(up_to) = up_to_seq {
            let target_branch = validated_branch
                .as_deref()
                .unwrap_or(snapshot.active_branch_id.as_str());
            let projection: GraphProjection = project_graph_at_step_via_ops(
                &self.store,
                &canonical_id,
                target_branch,
                Some(up_to),
            )?;
            snapshot.projection = projection;
        } else if snapshot.branches.is_empty() {
            snapshot.active_branch_id = DEFAULT_GRAPH_BRANCH_ID.to_string();
        }
        Ok(snapshot)
    }

    pub async fn fork(
        &self,
        params: ArtifactGraphForkParams,
    ) -> Result<GraphForkResult, ArtifactServiceError> {
        fork_artifact_graph(&self.store, &self.bus, &self.acp_pool, params).await
    }

    pub fn patch(&self, input: GraphPatchInput) -> Result<GraphPatchOutcome, ArtifactServiceError> {
        let (canonical_artifact_id, pkg) = self.resolve_widget(&input.raw_artifact_id)?;
        let widget_id = pkg.manifest.id.clone();

        let session_id = if input.caller_is_observer {
            let target_sid = input.caller_session_id.clone();
            if let Some(existing_owner) = pkg
                .manifest
                .artifact
                .as_ref()
                .and_then(|meta| meta.source_session_id.as_deref())
            {
                if target_sid.as_deref() != Some(existing_owner) {
                    return Err(ArtifactServiceError::ObserverForbidden(format!(
                        "canvas_graph_patch: artifact '{canonical_artifact_id}' belongs to another session"
                    )));
                }
            }
            target_sid
        } else {
            input.explicit_session_id.or(input.caller_session_id)
        };

        let store = &self.store;
        let actor = match input.explicit_actor {
            Some(a) => Some(a),
            None => match session_id.as_deref() {
                Some(sid) => store
                    .get_acp_session(sid)?
                    .map(|rec| rec.title)
                    .or_else(|| {
                        self.acp_pool
                            .acp_state()
                            .get_live_session(sid)
                            .map(|m| m.title)
                    }),
                None => None,
            },
        };

        let now_ms = EventBus::now_ms();
        let appended = store.append_graph_ops(
            &canonical_artifact_id,
            &input.branch_id,
            session_id.as_deref(),
            actor.as_deref(),
            input.note.as_deref(),
            &input.ops,
            now_ms,
        )?;

        let start_seq = appended.first().map_or(0, |r| r.seq);
        let end_seq = appended.last().map_or(0, |r| r.seq);

        let snapshot =
            load_graph_snapshot_via_ops(store, &canonical_artifact_id, Some(&input.branch_id))?;
        let summary = read_existing_graph_summary(store, &widget_id);
        let source_path = pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_path.as_deref());
        let next_state = build_graph_widget_state(
            &pkg.manifest.name,
            summary.as_deref(),
            source_path,
            &snapshot,
        );
        store.save_widget_state(&widget_id, &next_state, now_ms)?;

        let mut changed_node_ids = Vec::new();
        let mut changed_edge_ids = Vec::new();
        let mut changed_group_ids = Vec::new();
        for rec in &appended {
            match &rec.op {
                GraphOp::UpsertGroup { id, .. } => {
                    if !changed_group_ids.contains(id) {
                        changed_group_ids.push(id.clone());
                    }
                }
                GraphOp::AddNode { id, .. } | GraphOp::UpdateNode { id, .. } => {
                    if !changed_node_ids.contains(id) {
                        changed_node_ids.push(id.clone());
                    }
                }
                GraphOp::AddEdge {
                    id, from, to, kind, ..
                } => {
                    let eid = id
                        .clone()
                        .unwrap_or_else(|| derive_graph_edge_id(from, to, *kind));
                    if !changed_edge_ids.contains(&eid) {
                        changed_edge_ids.push(eid);
                    }
                }
                GraphOp::MarkMilestone { .. } => {}
            }
        }

        self.bus.publish_hub(
            HubEvent::GraphPatched(HubGraphPatchedPayload {
                action: "patched".to_string(),
                widget_id: widget_id.clone(),
                artifact_id: canonical_artifact_id.clone(),
                branch_id: input.branch_id.clone(),
                start_seq: Some(start_seq),
                end_seq: Some(end_seq),
                total_steps: Some(snapshot.projection.total_steps),
                changed_node_ids: Some(changed_node_ids.clone()),
                changed_edge_ids: Some(changed_edge_ids.clone()),
                changed_group_ids: Some(changed_group_ids.clone()),
                forked_from_branch: None,
                forked_from_seq: None,
                session_id: None,
                snapshot: snapshot.clone(),
                state: next_state.clone(),
            }),
            input.origin.as_str(),
        );

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %canonical_artifact_id,
            branch_id = %input.branch_id,
            start_seq,
            end_seq,
            ops_count = appended.len(),
            "patched Living Graph artifact via MCP"
        );

        let mut layout_warnings = Vec::new();
        for node in &snapshot.projection.nodes {
            if changed_node_ids.contains(&node.id) {
                for w in collect_sketch_layout_warnings_in_blocks(&node.blocks) {
                    if layout_warnings.len() < MAX_SKETCH_LAYOUT_WARNINGS {
                        layout_warnings.push(w);
                    }
                }
            }
        }

        Ok(GraphPatchOutcome {
            widget_id,
            artifact_id: canonical_artifact_id,
            branch_id: input.branch_id,
            start_seq,
            end_seq,
            total_steps: snapshot.projection.total_steps,
            changed_node_ids,
            changed_edge_ids,
            changed_group_ids,
            layout_warnings,
        })
    }

    pub fn read_for_mcp(
        &self,
        raw_artifact_id: &str,
        branch_id: &str,
        up_to_seq: Option<u64>,
        include_history: bool,
    ) -> Result<GraphMcpReadOutcome, ArtifactServiceError> {
        let (canonical_artifact_id, pkg) = self.resolve_widget(raw_artifact_id)?;
        let widget_id = pkg.manifest.id;
        let store = &self.store;
        if store
            .get_graph_branch(&canonical_artifact_id, branch_id)?
            .is_none()
        {
            return Err(ArtifactServiceError::InvalidInput(format!(
                "branch '{branch_id}' not found for graph artifact '{canonical_artifact_id}'"
            )));
        }

        let branches = store.list_graph_branches(&canonical_artifact_id)?;
        let projection =
            project_graph_at_step_via_ops(store, &canonical_artifact_id, branch_id, up_to_seq)?;
        let ops = if include_history {
            Some(store.resolve_branch_lineage_ops(&canonical_artifact_id, branch_id, up_to_seq)?)
        } else {
            None
        };

        Ok(GraphMcpReadOutcome {
            artifact_id: canonical_artifact_id,
            widget_id,
            branch_id: branch_id.to_string(),
            branches,
            projection,
            ops,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn initialize_delivered_graph(
        &self,
        artifact_id: &str,
        source_session_id: Option<&str>,
        actor: Option<&str>,
        initial_ops: &[GraphOp],
        initial_note: Option<&str>,
        title: &str,
        summary: Option<&str>,
        source_path: Option<&str>,
        now_ms: i64,
    ) -> Result<(Value, Vec<String>), ArtifactServiceError> {
        let store = &self.store;
        store.ensure_graph_branch(
            artifact_id,
            DEFAULT_GRAPH_BRANCH_ID,
            DEFAULT_GRAPH_BRANCH_ID,
            source_session_id,
            now_ms,
        )?;
        if !initial_ops.is_empty() {
            store.append_graph_ops(
                artifact_id,
                DEFAULT_GRAPH_BRANCH_ID,
                source_session_id,
                actor,
                initial_note,
                initial_ops,
                now_ms,
            )?;
        }
        let snapshot =
            load_graph_snapshot_via_ops(store, artifact_id, Some(DEFAULT_GRAPH_BRANCH_ID))?;
        let mut graph_warnings = Vec::new();
        for node in &snapshot.projection.nodes {
            for w in collect_sketch_layout_warnings_in_blocks(&node.blocks) {
                if graph_warnings.len() < MAX_SKETCH_LAYOUT_WARNINGS {
                    graph_warnings.push(w);
                }
            }
        }
        let state = build_graph_widget_state(title, summary, source_path, &snapshot);
        Ok((state, graph_warnings))
    }
}

/// Resolve a Living Graph widget package by `artifactId` (exact metadata match or deterministic widget ID).
pub fn resolve_graph_artifact_widget(
    store: &StateStore,
    raw_artifact_id: &str,
) -> Result<(String, WidgetPackage), ArtifactServiceError> {
    let trimmed = raw_artifact_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(ArtifactServiceError::InvalidInput(
            "missing or invalid 'artifactId'".into(),
        ));
    }
    let slug = sanitize_artifact_slug(trimmed)?;
    let candidate_widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{slug}");
    let pkg = match store.get_widget(&candidate_widget_id)? {
        Some(found) => found,
        None => store
            .list_widgets()?
            .into_iter()
            .find(|w| {
                w.manifest
                    .artifact
                    .as_ref()
                    .is_some_and(|a| a.artifact_id == trimmed)
            })
            .ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!("graph artifact '{trimmed}' not found"))
            })?,
    };

    let artifact_meta = pkg.manifest.artifact.as_ref().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!(
            "widget '{}' is not an artifact card",
            pkg.manifest.id
        ))
    })?;
    if artifact_meta.kind != WidgetArtifactKind::Graph {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "artifact '{}' has kind '{}', expected 'graph'",
            artifact_meta.artifact_id,
            artifact_meta.kind.as_str()
        )));
    }
    Ok((artifact_meta.artifact_id.clone(), pkg))
}

fn read_existing_graph_summary(store: &StateStore, widget_id: &str) -> Option<String> {
    store
        .get_widget_state(widget_id)
        .ok()
        .flatten()
        .and_then(|rec| {
            rec.state
                .get("subtitle")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
}

/// Fork a Living Graph at historical step `from_seq` (strictly isolating `> from_seq` history),
/// spawn a linked ACP session card with the truncated context snapshot, and switch the graph's
/// active branch to the newly created fork.
pub async fn fork_artifact_graph(
    store: &StateStore,
    bus: &EventBus,
    acp_pool: &AcpSessionPool,
    params: ArtifactGraphForkParams,
) -> Result<GraphForkResult, ArtifactServiceError> {
    let (canonical_artifact_id, pkg) = resolve_graph_artifact_widget(store, &params.artifact_id)?;
    let widget_id = pkg.manifest.id.clone();
    let from_branch = validate_graph_branch_id(&params.from_branch)?;
    let focus_node_id = match params
        .focus_node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(nid) => Some(validate_graph_identifier(
            nid,
            "focusNodeId",
            MAX_GRAPH_ID_LEN,
        )?),
        None => None,
    };

    let source_branch = store
        .get_graph_branch(&canonical_artifact_id, &from_branch)?
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
                "source branch '{from_branch}' not found for graph artifact '{canonical_artifact_id}'"
            ))
        })?;

    // Strict historical projection <= from_seq (zero > from_seq leakage).
    let truncated_projection = project_graph_at_step_via_ops(
        store,
        &canonical_artifact_id,
        &from_branch,
        Some(params.from_seq),
    )?;
    if params.from_seq > truncated_projection.total_steps {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "fromSeq ({}) exceeds latest step ({}) on branch '{}'",
            params.from_seq, truncated_projection.total_steps, from_branch
        )));
    }

    let parent_session_id = source_branch.source_session_id.clone().or_else(|| {
        pkg.manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.clone())
    });
    let parent_session = match parent_session_id.as_deref() {
        Some(sid) => store.get_acp_session(sid)?,
        None => None,
    };

    // Resolve target canvas: parent session canvas -> widget layout canvas -> active canvas.
    let settings = store.load_desktop_settings()?;
    let target_canvas_id = if let Some(ref ps) = parent_session {
        ps.canvas_id.clone()
    } else {
        let canvases = store.list_canvases()?;
        let mut found_canvas: Option<String> = None;
        for c in canvases {
            let layouts = store.list_layouts_for_canvas(&c.id)?;
            if layouts
                .iter()
                .any(|l| l.widget_id == widget_id && l.visible)
            {
                found_canvas = Some(c.id);
                break;
            }
        }
        found_canvas.unwrap_or_else(|| settings.active_canvas_id.clone())
    };

    // Resolve valid local working directory for spawned ACP session.
    let resolved_cwd = params
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(expand_tilde_path)
        .or_else(|| {
            parent_session
                .as_ref()
                .map(|ps| ps.cwd.clone())
                .filter(|p| Path::new(p).is_dir())
        })
        .or_else(|| {
            settings
                .default_cwd
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde_path)
                .filter(|p| Path::new(p).is_dir())
        })
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        })
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput("unable to resolve a valid working directory".into())
        })?;

    if !Path::new(&resolved_cwd).is_dir() {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "invalid working directory '{resolved_cwd}'"
        )));
    }

    let engine = match params
        .engine
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => normalize_engine_id(raw)
            .ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!("unknown ACP engine '{raw}'"))
            })?
            .to_string(),
        None => parent_session
            .as_ref()
            .map(|ps| ps.engine.clone())
            .or_else(|| {
                detect_available_agents()
                    .into_iter()
                    .find(|a| a.installed)
                    .map(|a| a.id)
            })
            .unwrap_or_else(|| "claude".to_string()),
    };

    let now_ms = EventBus::now_ms();
    let new_branch = store.create_graph_fork_branch(
        &canonical_artifact_id,
        &from_branch,
        params.from_seq,
        focus_node_id.as_deref(),
        &params.title,
        None,
        now_ms,
    )?;

    let truncated_context = build_truncated_fork_context(
        &truncated_projection,
        &new_branch,
        focus_node_id.as_deref(),
        &params.prompt,
    );

    let fork_system_prompt = format!(
        "You are continuing a forked exploration of Living Graph artifact \"{canonical_artifact_id}\" on branch \"{}\" (forked from {from_branch} @ Step {}). Append incremental graph steps via MCP tool `canvas_graph_patch` targeting branchId=\"{}\".",
        new_branch.branch_id, params.from_seq, new_branch.branch_id
    );

    let session_title = format!("{} · {}", new_branch.title, new_branch.branch_id);
    let permission_mode = Some(
        settings
            .default_acp_permission_mode
            .to_acp_permission_mode(),
    );
    let parent_label = parent_session.as_ref().map(|ps| ps.title.clone());

    let spawned = match acp_pool
        .spawn_session_card(AcpSpawnParams {
            canvas_id: target_canvas_id.clone(),
            title: session_title,
            engine,
            cwd: resolved_cwd,
            initial_prompt: Some(truncated_context.clone()),
            system_prompt: Some(fork_system_prompt),
            permission_mode,
            auto_deliver_artifacts: None,
            model: None,
            thought_level: None,
            parent_session_id: parent_session_id.clone(),
            parent_label,
        })
        .await
    {
        Ok(outcome) => outcome,
        Err(err) => {
            let _ = store.delete_graph_branch(&canonical_artifact_id, &new_branch.branch_id);
            return Err(ArtifactServiceError::from(err));
        }
    };

    let _ = store.update_graph_branch_session(
        &canonical_artifact_id,
        &new_branch.branch_id,
        &spawned.session_id,
    );

    let updated_branch = store
        .get_graph_branch(&canonical_artifact_id, &new_branch.branch_id)?
        .unwrap_or(new_branch);

    let snapshot = load_graph_snapshot_via_ops(
        store,
        &canonical_artifact_id,
        Some(&updated_branch.branch_id),
    )?;
    let summary = read_existing_graph_summary(store, &widget_id);
    let source_path = pkg
        .manifest
        .artifact
        .as_ref()
        .and_then(|a| a.source_path.as_deref());
    let next_state = build_graph_widget_state(
        &pkg.manifest.name,
        summary.as_deref(),
        source_path,
        &snapshot,
    );
    store.save_widget_state(&widget_id, &next_state, EventBus::now_ms())?;

    bus.publish_hub(
        HubEvent::GraphPatched(HubGraphPatchedPayload {
            action: "forked".to_string(),
            widget_id: widget_id.clone(),
            artifact_id: canonical_artifact_id.clone(),
            branch_id: updated_branch.branch_id.clone(),
            start_seq: None,
            end_seq: None,
            total_steps: None,
            changed_node_ids: None,
            changed_edge_ids: None,
            changed_group_ids: None,
            forked_from_branch: updated_branch.forked_from_branch.clone(),
            forked_from_seq: updated_branch.forked_from_seq,
            session_id: Some(spawned.session_id.clone()),
            snapshot: snapshot.clone(),
            state: next_state,
        }),
        Origin::AcpArtifactGraphFork.as_str(),
    );

    let session_record = store.get_acp_session(&spawned.session_id)?.ok_or_else(|| {
        ArtifactServiceError::InvalidInput("spawned ACP session not persisted".into())
    })?;

    tracing::info!(
        artifact_id = %canonical_artifact_id,
        from_branch = %from_branch,
        from_seq = params.from_seq,
        new_branch = %updated_branch.branch_id,
        session_id = %session_record.session_id,
        "forked Living Graph artifact into new branch and ACP session"
    );

    Ok(GraphForkResult {
        ok: true,
        artifact_id: canonical_artifact_id,
        widget_id,
        branch: updated_branch,
        session: session_record,
        truncated_context,
    })
}

pub fn project_graph_at_step_via_ops(
    store: &StateStore,
    artifact_id: &str,
    branch_id: &str,
    up_to_seq: Option<u64>,
) -> Result<GraphProjection, ArtifactServiceError> {
    let full_ops = store.resolve_branch_lineage_ops(artifact_id, branch_id, None)?;
    Ok(project_graph_ops(
        artifact_id,
        branch_id,
        &full_ops,
        up_to_seq,
    ))
}

pub fn load_graph_snapshot_via_ops(
    store: &StateStore,
    artifact_id: &str,
    active_branch_id: Option<&str>,
) -> Result<GraphArtifactSnapshot, ArtifactServiceError> {
    let (branches, ops_by_branch) = store.list_graph_ops_by_branch(artifact_id)?;
    let resolved_active = active_branch_id
        .filter(|bid| branches.iter().any(|b| b.branch_id == *bid))
        .or_else(|| {
            branches
                .iter()
                .find(|b| b.branch_id == DEFAULT_GRAPH_BRANCH_ID)
                .map(|b| b.branch_id.as_str())
        })
        .or_else(|| branches.first().map(|b| b.branch_id.as_str()))
        .unwrap_or(DEFAULT_GRAPH_BRANCH_ID)
        .to_string();

    let full_active_ops = store.resolve_branch_lineage_ops(artifact_id, &resolved_active, None)?;
    let projection = project_graph_ops(artifact_id, &resolved_active, &full_active_ops, None);

    Ok(GraphArtifactSnapshot {
        artifact_id: artifact_id.to_string(),
        active_branch_id: resolved_active,
        branches,
        ops_by_branch,
        projection,
    })
}
