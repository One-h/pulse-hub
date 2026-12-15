use crate::acp::{
    canonical_observer_board_artifact_id, canonical_observer_graph_artifact_id,
    collect_sketch_summary_tags_recursive, collect_top_level_fade_summary, OBSERVER_DELIVER_AUTHOR,
};
use crate::artifact::content::{
    collect_flow_block_ids, collect_sketch_block_ids, parse_rich_blocks_lossy,
    sanitize_artifact_slug,
};
use crate::artifact::error::ArtifactServiceError;
use crate::artifact::logic_js::{build_artifact_live_logic_js, build_artifact_static_logic_js};
use hub_app::WidgetService;
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use serde_json::json;
use widget_pkg::{
    ActionSpec, ArtifactLiveProposal, DataSourceSpec, ResolverSpec, WidgetArtifactMeta,
    WidgetPackage, WidgetPermissions,
};

pub(super) struct ResolvedLiveProposal {
    pub live_proposal: Option<ArtifactLiveProposal>,
    pub live_status: ArtifactLiveStatus,
    pub permissions: WidgetPermissions,
    pub sources: Vec<DataSourceSpec>,
    pub resolvers: Vec<ResolverSpec>,
    pub topics: Vec<String>,
    pub actions: Vec<ActionSpec>,
    pub permission_reset: bool,
    pub should_schedule_sources: bool,
}

pub(super) fn build_logic_js_for_meta(
    artifact_meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
) -> Result<String, ArtifactServiceError> {
    if artifact_meta.live_status == ArtifactLiveStatus::Active {
        if let Some(proposal) = artifact_meta.live_proposal.as_ref() {
            return Ok(build_artifact_live_logic_js(
                artifact_meta,
                title,
                summary.or(proposal.summary.as_deref()),
                proposal,
            )?);
        }
    }
    Ok(build_artifact_static_logic_js(
        artifact_meta,
        title,
        summary,
    )?)
}

pub(super) fn resolve_live_proposal_state(
    existing_widget: Option<&WidgetPackage>,
    explicit_live_proposal: Option<ArtifactLiveProposal>,
    source_session_id: Option<&str>,
) -> ResolvedLiveProposal {
    let existing_artifact = existing_widget.and_then(|pkg| pkg.manifest.artifact.as_ref());
    let was_active =
        existing_artifact.is_some_and(|meta| meta.live_status == ArtifactLiveStatus::Active);

    match explicit_live_proposal {
        Some(proposal) => {
            if was_active {
                let prev_pkg = existing_widget.expect("active artifact must exist");
                let granted = &prev_pkg.manifest.permissions;
                let prev_art = existing_artifact.expect("active artifact metadata");
                let perms_ok = proposal.permissions.is_subset_of(granted);
                let resolvers_ok = proposal.resolvers.is_empty()
                    || proposal.resolvers == prev_pkg.manifest.resolvers;
                let feedback_ok = proposal.is_acp_feedback_within_approved(
                    prev_art.live_proposal.as_ref(),
                    prev_art.source_session_id.as_deref(),
                    source_session_id,
                );
                if perms_ok && resolvers_ok && feedback_ok {
                    let non_push = proposal.non_push_sources();
                    let topics = proposal.resolved_topics();
                    let perms = proposal.permissions.clone();
                    let resolvers = proposal.resolvers.clone();
                    let actions = proposal.actions.clone();
                    ResolvedLiveProposal {
                        live_proposal: Some(proposal),
                        live_status: ArtifactLiveStatus::Active,
                        permissions: perms,
                        sources: non_push,
                        resolvers,
                        topics,
                        actions,
                        permission_reset: false,
                        should_schedule_sources: true,
                    }
                } else {
                    // Privilege scope, resolvers, or acpFeedback expanded/changed: revoke active sources & feedback and require re-approval.
                    ResolvedLiveProposal {
                        live_proposal: Some(proposal),
                        live_status: ArtifactLiveStatus::PendingApproval,
                        permissions: WidgetPermissions::default(),
                        sources: vec![],
                        resolvers: vec![],
                        topics: vec![],
                        actions: vec![],
                        permission_reset: true,
                        should_schedule_sources: false,
                    }
                }
            } else {
                // Always land new or inactive live proposals with zero permissions and no running sources.
                ResolvedLiveProposal {
                    live_proposal: Some(proposal),
                    live_status: ArtifactLiveStatus::PendingApproval,
                    permissions: WidgetPermissions::default(),
                    sources: vec![],
                    resolvers: vec![],
                    topics: vec![],
                    actions: vec![],
                    permission_reset: false,
                    should_schedule_sources: false,
                }
            }
        }
        None => {
            if was_active {
                let prev_pkg = existing_widget.expect("active artifact must exist");
                let prev_art = existing_artifact.expect("active artifact metadata");
                ResolvedLiveProposal {
                    live_proposal: prev_art.live_proposal.clone(),
                    live_status: ArtifactLiveStatus::Active,
                    permissions: prev_pkg.manifest.permissions.clone(),
                    sources: prev_pkg.manifest.sources.clone(),
                    resolvers: prev_pkg.manifest.resolvers.clone(),
                    topics: prev_pkg.manifest.topics.clone(),
                    actions: prev_pkg.manifest.actions.clone(),
                    permission_reset: false,
                    should_schedule_sources: true,
                }
            } else if let Some(prev_art) = existing_artifact {
                ResolvedLiveProposal {
                    live_proposal: prev_art.live_proposal.clone(),
                    live_status: prev_art.live_status,
                    permissions: WidgetPermissions::default(),
                    sources: vec![],
                    resolvers: vec![],
                    topics: vec![],
                    actions: vec![],
                    permission_reset: false,
                    should_schedule_sources: false,
                }
            } else {
                ResolvedLiveProposal {
                    live_proposal: None,
                    live_status: ArtifactLiveStatus::Static,
                    permissions: WidgetPermissions::default(),
                    sources: vec![],
                    resolvers: vec![],
                    topics: vec![],
                    actions: vec![],
                    permission_reset: false,
                    should_schedule_sources: false,
                }
            }
        }
    }
}

fn find_unarchived_observer_artifact(
    widget_service: &WidgetService,
    main_session_id: &str,
    kind: WidgetArtifactKind,
    canonical_id: &str,
) -> Result<Option<WidgetPackage>, ArtifactServiceError> {
    let mut fallback: Option<WidgetPackage> = None;
    for pkg in widget_service.list()? {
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

pub(super) fn resolve_observer_artifact_id(
    widget_service: &WidgetService,
    main_session_id: &str,
    kind: WidgetArtifactKind,
    raw_artifact_id: &str,
    raw_slug: &str,
) -> Result<String, ArtifactServiceError> {
    let canonical_id = match kind {
        WidgetArtifactKind::Rich => canonical_observer_board_artifact_id(main_session_id),
        WidgetArtifactKind::Graph => canonical_observer_graph_artifact_id(main_session_id),
        _ => return Ok(raw_artifact_id.to_string()),
    };

    let Some(existing_pkg) =
        find_unarchived_observer_artifact(widget_service, main_session_id, kind, &canonical_id)?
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
        return Err(ArtifactServiceError::ObserverSingleBoardConflict { message, data });
    }

    let mut sketch_tags = Vec::new();
    let mut sketch_ids = Vec::new();
    let mut flow_ids = Vec::new();
    let mut fadeable_blocks = Vec::new();
    if let Some(st) = widget_service.get_state(&existing_pkg.manifest.id)? {
        let blocks = parse_rich_blocks_lossy(&st.state);
        if !blocks.is_empty() {
            sketch_ids = collect_sketch_block_ids(&blocks);
            flow_ids = collect_flow_block_ids(&blocks);
            let mut anon_idx = 0usize;
            collect_sketch_summary_tags_recursive(&blocks, 0, &mut anon_idx, &[], &mut sketch_tags);
            (fadeable_blocks, _) = collect_top_level_fade_summary(&blocks, &[]);
        }
    }

    let sketch_hint = if sketch_tags.is_empty() {
        String::new()
    } else {
        format!(" Existing boards: {}.", sketch_tags.join(" "))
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
        "observer single-whiteboard rule: session '{main_session_id}' already has its canonical observer whiteboard artifactId=\"{existing_aid}\"; refusing to create a duplicate rich card with artifactId=\"{raw_artifact_id}\".{sketch_hint}{fade_hint} Use canvas_rich_patch(artifactId: \"{existing_aid}\", ...) instead: call append_items to evolve the existing flow/sketch in-place, or update_block(faded: true) on old blocks + append_block for a new turn section + optional title update."
    );
    let data = json!({
        "code": "OBSERVER_SINGLE_BOARD_EXISTS",
        "kind": "rich",
        "artifactId": existing_aid,
        "requestedArtifactId": raw_artifact_id,
        "sketchBlockIds": sketch_ids,
        "flowBlockIds": flow_ids,
        "sketchSummary": sketch_tags,
        "fadeableBlockIds": fadeable_blocks,
        "recommendedTool": "canvas_rich_patch",
    });
    Err(ArtifactServiceError::ObserverSingleBoardConflict { message, data })
}
