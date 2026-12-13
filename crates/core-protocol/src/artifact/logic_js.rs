use widget_pkg::{scan_sandbox_code, ArtifactLiveProposal, WidgetArtifactMeta, WidgetPkgError};

fn artifact_meta_context_snippet(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
) -> Result<String, WidgetPkgError> {
    let meta_json = serde_json::to_string(&serde_json::json!({
        "artifactId": meta.artifact_id,
        "kind": meta.kind.as_str(),
        "version": meta.version,
        "title": title,
        "sourceSessionId": meta.source_session_id,
        "sourceUrl": meta.source_url,
        "sourcePath": meta.source_path,
        "sourceMtimeMs": meta.source_mtime_ms,
        "sourceHash": meta.source_hash,
        "sourceManaged": meta.source_managed,
        "summary": summary,
        "liveStatus": meta.live_status.as_str(),
    }))?;

    Ok(format!(
        r#"const ARTIFACT_META = {meta_json};

export function toContext(state) {{
  const safeState = state && typeof state === 'object' ? state : {{}};
  const base = {{
    artifactId: ARTIFACT_META.artifactId,
    kind: ARTIFACT_META.kind,
    version: ARTIFACT_META.version,
    liveStatus: ARTIFACT_META.liveStatus,
    title: typeof safeState.title === 'string' && safeState.title.trim() ? safeState.title : ARTIFACT_META.title,
    sourceSessionId: ARTIFACT_META.sourceSessionId ?? null,
    sourceUrl: ARTIFACT_META.sourceUrl ?? null,
    sourcePath: ARTIFACT_META.sourcePath ?? null,
    summary: ARTIFACT_META.summary ?? (typeof safeState.subtitle === 'string' ? safeState.subtitle : null),
  }};
  if (ARTIFACT_META.kind === 'markdown') {{
    const blocks = Array.isArray(safeState.blocks) ? safeState.blocks : [];
    const mdBlock = blocks.find((b) => b && b.type === 'markdown' && typeof b.content === 'string');
    return {{ ...base, markdown: mdBlock ? mdBlock.content : '' }};
  }}
  if (ARTIFACT_META.kind === 'pr') {{
    return {{ ...base, pr: safeState.pr ?? null, badge: safeState.badge ?? null }};
  }}
  if (ARTIFACT_META.kind === 'html') {{
    return {{ ...base, state: safeState }};
  }}
  if (ARTIFACT_META.kind === 'graph') {{
    const g = safeState.graph && typeof safeState.graph === 'object' ? safeState.graph : null;
    const proj = g && g.projection && typeof g.projection === 'object' ? g.projection : null;
    return {{
      ...base,
      activeBranchId: g ? g.activeBranchId ?? 'main' : 'main',
      branches: g && Array.isArray(g.branches) ? g.branches.map((b) => ({{ branchId: b.branchId, title: b.title, forkedFromBranch: b.forkedFromBranch ?? null, forkedFromSeq: b.forkedFromSeq ?? null }})) : [],
      stepSeq: proj ? proj.stepSeq ?? 0 : 0,
      totalSteps: proj ? proj.totalSteps ?? 0 : 0,
      groups: proj && Array.isArray(proj.groups) ? proj.groups.map((grp) => ({{ id: grp.id, title: grp.title }})) : [],
      nodes: proj && Array.isArray(proj.nodes) ? proj.nodes.map((n) => ({{ id: n.id, title: n.title, status: n.status, groupId: n.groupId ?? null, summary: n.summary ?? null, evidence: n.evidence ?? null, fileRef: n.fileRef ?? null }})) : [],
      edges: proj && Array.isArray(proj.edges) ? proj.edges.map((e) => ({{ from: e.from, to: e.to, kind: e.kind, label: e.label ?? null }})) : [],
      milestones: proj && Array.isArray(proj.milestones) ? proj.milestones.map((m) => ({{ seq: m.seq, title: m.title }})) : [],
    }};
  }}
  return {{
    ...base,
    badge: safeState.badge ?? null,
    blocks: Array.isArray(safeState.blocks) ? safeState.blocks : [],
  }};
}}"#
    ))
}

/// Build the default inert `logic.js` for a static or pending-approval artifact card.
pub fn build_artifact_static_logic_js(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
) -> Result<String, WidgetPkgError> {
    let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
    Ok(format!(
        r#"export function onEvent(_event, state) {{
  return state;
}}

{ctx_snippet}
"#
    ))
}

/// Build the sandboxed `logic.js` for an activated live artifact card.
/// Uses `proposal.logic_js` when supplied (after static scanning), otherwise falls back
/// to a safe general-purpose mapper that updates SchemaCard/PR/Markdown/HTML state on events.
pub fn build_artifact_live_logic_js(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
    proposal: &ArtifactLiveProposal,
) -> Result<String, WidgetPkgError> {
    if let Some(custom) = proposal
        .logic_js
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        scan_sandbox_code("liveProposal.logicJs", custom)?;
        if custom.contains("toContext") {
            return Ok(custom.to_string());
        }
        let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
        return Ok(format!("{custom}\n\n{ctx_snippet}\n"));
    }

    let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
    Ok(format!(
        r#"function mapLiveTone(raw) {{
  const key = String(raw || '').trim().toLowerCase();
  if (['merged', 'approved', 'pass', 'passed', 'passing', 'success', 'ok', 'healthy', 'done'].includes(key)) return 'success';
  if (['fail', 'failed', 'failing', 'failure', 'error', 'closed', 'rejected', 'changes_requested', 'down'].includes(key)) return 'danger';
  if (['running', 'pending', 'queued', 'in_progress', 'review', 'warning', 'degraded'].includes(key)) return 'warning';
  if (['draft', 'wip', 'idle'].includes(key)) return 'muted';
  return 'accent';
}}

export function onEvent(event, state) {{
  const safeState = state && typeof state === 'object' ? {{ ...state }} : {{}};
  const payload = event && event.payload !== undefined ? event.payload : null;
  const ts = event && typeof event.ts === 'number' ? event.ts : Date.now();
  safeState.lastUpdatedAt = ts;
  safeState.livePulseTs = ts;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {{
    safeState.liveData = payload;
    return safeState;
  }}

  if (ARTIFACT_META.kind === 'html') {{
    return {{ ...safeState, ...payload, liveData: payload, lastUpdatedAt: ts, livePulseTs: ts }};
  }}

  if (typeof payload.title === 'string' && payload.title.trim()) {{
    safeState.title = payload.title.trim();
  }}
  if (typeof payload.subtitle === 'string' && payload.subtitle.trim()) {{
    safeState.subtitle = payload.subtitle.trim();
  }}
  if (typeof payload.badge === 'string' && payload.badge.trim()) {{
    safeState.badge = payload.badge.trim();
  }}
  if (typeof payload.badgeTone === 'string' && payload.badgeTone.trim()) {{
    safeState.badgeTone = payload.badgeTone.trim();
  }}
  if (typeof payload.footer === 'string' && payload.footer.trim()) {{
    safeState.footer = payload.footer.trim();
  }}
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {{
    safeState.blocks = payload.blocks;
  }}

  if (ARTIFACT_META.kind === 'markdown' && typeof payload.markdown === 'string' && payload.markdown.trim()) {{
    safeState.blocks = [{{ type: 'markdown', content: payload.markdown }}];
  }}

  if (ARTIFACT_META.kind === 'pr') {{
    const prevPr = safeState.pr && typeof safeState.pr === 'object' ? {{ ...safeState.pr }} : {{}};
    const nextStateRaw = typeof payload.state === 'string' ? payload.state : (typeof payload.status === 'string' ? payload.status : null);
    if (nextStateRaw) {{
      prevPr.status = nextStateRaw;
      if (!payload.badge) {{
        safeState.badge = nextStateRaw.toUpperCase();
        safeState.badgeTone = mapLiveTone(nextStateRaw);
      }}
    }}
    if (typeof payload.ci === 'string' && payload.ci.trim()) {{
      prevPr.ci = payload.ci.trim();
    }}
    if (typeof payload.reviewDecision === 'string' && payload.reviewDecision.trim()) {{
      prevPr.reviewDecision = payload.reviewDecision.trim();
    }}
    safeState.pr = prevPr;
  }}

  if (payload.status === 'error' && typeof payload.error === 'string' && payload.error.trim()) {{
    safeState.badge = 'ERROR';
    safeState.badgeTone = 'danger';
    safeState.footer = payload.error.trim();
  }} else if (!payload.badge && typeof payload.status === 'string' && payload.status.trim()) {{
    safeState.badge = payload.status.trim().toUpperCase();
    safeState.badgeTone = mapLiveTone(payload.status);
  }}

  safeState.liveData = payload;
  return safeState;
}}

{ctx_snippet}
"#
    ))
}
