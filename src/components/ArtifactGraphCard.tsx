import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyTextToClipboard } from '../canvas-runtime/acpSessionTimeline';
import { isSafeArtifactUrl } from '../canvas-runtime/artifactDeliverables';
import {
  computeGraphLayout,
  DEFAULT_GRAPH_BRANCH_ID,
  extractGraphSnapshotFromState,
  formatGraphStepCaption,
  projectGraphAtStep,
  type GraphForkRequestPayload,
} from '../canvas-runtime/artifactGraph';
import type { GraphNodeStatus } from '../generated/protocol';
import { useI18n } from '../i18n';
import '../styles/artifact-graph.css';

export interface ArtifactGraphCardProps {
  widgetId: string;
  artifactId: string;
  title: string;
  sourceSessionId?: string | null;
  widgetState: Record<string, unknown>;
  mode: 'card' | 'focus';
  windowHidden?: boolean;
  onRequestFork?: (payload: GraphForkRequestPayload) => void;
}

const STATUS_ICONS: Record<GraphNodeStatus, string> = {
  exploring: '◌',
  active: '●',
  verified: '✓',
  rejected: '✕',
  blocked: '!',
  decided: '★',
};

const PLAYBACK_INTERVAL_MS: Record<1 | 2, number> = {
  1: 900,
  2: 450,
};

export const ArtifactGraphCard: React.FC<ArtifactGraphCardProps> = ({
  widgetId,
  artifactId,
  title,
  sourceSessionId = null,
  widgetState,
  mode,
  windowHidden = false,
  onRequestFork,
}) => {
  const { resolvedLocale, t } = useI18n();
  const g = t.artifactGraph;
  const compact = mode === 'card';

  const snapshot = useMemo(
    () => extractGraphSnapshotFromState(widgetState, artifactId),
    [widgetState, artifactId],
  );

  const snapshotActiveBranch = snapshot?.activeBranchId ?? DEFAULT_GRAPH_BRANCH_ID;
  const [selectedBranchId, setSelectedBranchId] = useState<string>(snapshotActiveBranch);
  const prevSnapshotActiveBranchRef = useRef<string>(snapshotActiveBranch);

  // Follow external branch switches (e.g., right after Fork creates a new branch)
  useEffect(() => {
    if (snapshotActiveBranch !== prevSnapshotActiveBranchRef.current) {
      prevSnapshotActiveBranchRef.current = snapshotActiveBranch;
      setSelectedBranchId(snapshotActiveBranch);
      setReplaySeq(null);
      setIsPlaying(false);
      setSelectedNodeId(null);
    }
  }, [snapshotActiveBranch]);

  const branches = snapshot?.branches ?? [];
  const effectiveBranchId = useMemo(() => {
    if (branches.some((b) => b.branchId === selectedBranchId)) {
      return selectedBranchId;
    }
    return branches[0]?.branchId ?? DEFAULT_GRAPH_BRANCH_ID;
  }, [branches, selectedBranchId]);

  const activeBranchMeta = useMemo(
    () => branches.find((b) => b.branchId === effectiveBranchId) ?? null,
    [branches, effectiveBranchId],
  );

  // `replaySeq === null` means pinned to the live latest step of the active branch.
  const [replaySeq, setReplaySeq] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2>(1);
  const [hideRejected, setHideRejected] = useState<boolean>(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [copiedRef, setCopiedRef] = useState<boolean>(false);

  // Live single-shot CSS pulse tracking (0 FPS when idle)
  const latestBranchProjection = useMemo(() => {
    if (!snapshot) return null;
    return projectGraphAtStep(snapshot, effectiveBranchId, null);
  }, [snapshot, effectiveBranchId]);

  const totalSteps = latestBranchProjection?.totalSteps ?? 0;
  const currentStep =
    replaySeq === null ? totalSteps : Math.max(0, Math.min(totalSteps, replaySeq));
  const isHistorical = totalSteps > 0 && currentStep < totalSteps;

  const prevLiveStepRef = useRef<number>(totalSteps);
  const [pulseNonce, setPulseNonce] = useState<number>(0);

  useEffect(() => {
    if (totalSteps > prevLiveStepRef.current && replaySeq === null) {
      setPulseNonce((n) => n + 1);
    }
    prevLiveStepRef.current = totalSteps;
  }, [totalSteps, replaySeq]);

  const projection = useMemo(() => {
    if (!snapshot) return null;
    if (replaySeq === null) return latestBranchProjection;
    return projectGraphAtStep(snapshot, effectiveBranchId, currentStep);
  }, [snapshot, effectiveBranchId, replaySeq, currentStep, latestBranchProjection]);

  // Stop playback automatically when window is hidden or totalSteps <= 1
  useEffect(() => {
    if (windowHidden || totalSteps <= 1) {
      setIsPlaying(false);
    }
  }, [windowHidden, totalSteps]);

  // Deterministic step-interval timer ONLY while actively playing (zero rAF, 0 FPS when paused)
  useEffect(() => {
    if (!isPlaying || windowHidden || totalSteps <= 1) return;
    const timer = window.setInterval(() => {
      setReplaySeq((prev) => {
        const cur = prev === null ? totalSteps : prev;
        if (cur >= totalSteps) {
          setIsPlaying(false);
          return null;
        }
        const next = cur + 1;
        if (next >= totalSteps) {
          setIsPlaying(false);
          return null;
        }
        return next;
      });
    }, PLAYBACK_INTERVAL_MS[playbackSpeed]);
    return () => window.clearInterval(timer);
  }, [isPlaying, windowHidden, totalSteps, playbackSpeed]);

  const layout = useMemo(() => {
    if (!projection) return null;
    return computeGraphLayout(projection, {
      hideRejected,
      compact,
      defaultGroupTitle: g.defaultGroupTitle,
    });
  }, [projection, hideRejected, compact, g.defaultGroupTitle]);

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !projection) return null;
    return projection.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [selectedNodeId, projection]);

  const stepCaption = useMemo(
    () => formatGraphStepCaption(projection?.lastStep ?? null, resolvedLocale),
    [projection?.lastStep, resolvedLocale],
  );

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const [stageScale, setStageScale] = useState<number>(1);

  const handleFitView = () => {
    const wrap = stageWrapRef.current;
    if (!wrap || !layout) {
      setStageScale(1);
      return;
    }
    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      setStageScale(1);
      return;
    }
    const fit = Math.min(1, rect.width / layout.width, rect.height / layout.height);
    setStageScale(Math.max(0.45, Math.round(fit * 100) / 100));
    wrap.scrollTo({ left: 0, top: 0 });
  };

  // Auto-reset scale on mode switch
  useEffect(() => {
    setStageScale(1);
  }, [mode]);

  const handleTogglePlay = () => {
    if (totalSteps <= 1) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (currentStep >= totalSteps) {
      setReplaySeq(1);
    }
    setIsPlaying(true);
  };

  const handleStepPrev = () => {
    if (totalSteps <= 0) return;
    setIsPlaying(false);
    setReplaySeq((prev) => {
      const cur = prev === null ? totalSteps : prev;
      const next = Math.max(1, cur - 1);
      return next >= totalSteps ? null : next;
    });
  };

  const handleStepNext = () => {
    if (totalSteps <= 0) return;
    setIsPlaying(false);
    setReplaySeq((prev) => {
      const cur = prev === null ? totalSteps : prev;
      const next = Math.min(totalSteps, cur + 1);
      return next >= totalSteps ? null : next;
    });
  };

  const handleSliderChange = (nextVal: number) => {
    setIsPlaying(false);
    const clamped = Math.max(1, Math.min(totalSteps, nextVal));
    setReplaySeq(clamped >= totalSteps ? null : clamped);
  };

  const handleBranchChange = (nextBranch: string) => {
    setIsPlaying(false);
    setSelectedBranchId(nextBranch);
    setReplaySeq(null);
    setSelectedNodeId(null);
  };

  const handleCopyFileRef = async (refText: string) => {
    const ok = await copyTextToClipboard(refText);
    if (!ok) return;
    setCopiedRef(true);
    window.setTimeout(() => setCopiedRef(false), 1500);
  };

  const triggerFork = (focusNode?: { id: string; title: string } | null) => {
    if (!onRequestFork || !projection) return;
    setIsPlaying(false);
    onRequestFork({
      widgetId,
      artifactId: snapshot?.artifactId ?? artifactId,
      artifactTitle: title,
      fromBranch: effectiveBranchId,
      fromSeq: currentStep,
      focusNodeId: focusNode?.id ?? selectedNode?.id ?? null,
      focusNodeTitle: focusNode?.title ?? selectedNode?.title ?? null,
      sourceSessionId: activeBranchMeta?.sourceSessionId ?? sourceSessionId,
    });
  };

  const markerId = `graph-arrow-${widgetId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${mode}`;
  const rejectedCount = layout?.rejectedTotalCount ?? 0;

  return (
    <div
      className={`artifact-graph-root artifact-graph-root--${mode}`}
      data-testid="artifact-graph-card"
      data-graph-mode={mode}
      data-graph-branch={effectiveBranchId}
      data-graph-step={currentStep}
      data-graph-total-steps={totalSteps}
      data-graph-playing={isPlaying ? 'true' : 'false'}
      data-graph-historical={isHistorical ? 'true' : 'false'}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Top toolbar: branch selector + rejected toggle + fit */}
      <div className="artifact-graph-toolbar" data-testid="graph-toolbar">
        <div className="artifact-graph-toolbar-left">
          <div className="artifact-graph-branch-wrap">
            <select
              className="artifact-graph-branch-select"
              data-testid="graph-branch-select"
              aria-label={g.branchSelectLabel}
              value={effectiveBranchId}
              onChange={(e) => handleBranchChange(e.target.value)}
            >
              {branches.length > 0 ? (
                branches.map((b) => (
                  <option key={b.branchId} value={b.branchId}>
                    {b.branchId === DEFAULT_GRAPH_BRANCH_ID
                      ? `${g.branchMainLabel} (main)`
                      : `${b.title} (${b.branchId})`}
                  </option>
                ))
              ) : (
                <option value={DEFAULT_GRAPH_BRANCH_ID}>{g.branchMainLabel} (main)</option>
              )}
            </select>

            {activeBranchMeta?.forkedFromBranch &&
              typeof activeBranchMeta.forkedFromSeq === 'number' && (
                <span
                  className="artifact-graph-fork-origin-pill"
                  data-testid="graph-fork-origin-pill"
                  title={g.branchForkTag(
                    activeBranchMeta.forkedFromBranch,
                    activeBranchMeta.forkedFromSeq,
                  )}
                >
                  {g.branchForkTag(
                    activeBranchMeta.forkedFromBranch,
                    activeBranchMeta.forkedFromSeq,
                  )}
                </span>
              )}
          </div>
        </div>

        <div className="artifact-graph-toolbar-right">
          {rejectedCount > 0 && (
            <button
              type="button"
              className={`artifact-graph-tool-btn ${hideRejected ? 'is-active' : ''}`}
              data-testid="graph-toggle-rejected-btn"
              data-hide-rejected={hideRejected ? 'true' : 'false'}
              onClick={() => setHideRejected((prev) => !prev)}
            >
              {hideRejected
                ? g.showRejectedLabel(rejectedCount)
                : g.hideRejectedLabel(rejectedCount)}
            </button>
          )}

          {mode === 'focus' && layout && layout.nodes.length > 0 && (
            <button
              type="button"
              className="artifact-graph-tool-btn"
              data-testid="graph-fit-btn"
              onClick={handleFitView}
            >
              {g.fitViewBtn}
            </button>
          )}
        </div>
      </div>

      {/* Main Graph Viewport */}
      <div ref={stageWrapRef} className="artifact-graph-stage-wrap" data-testid="graph-stage">
        {!layout || (layout.nodes.length === 0 && layout.groups.length === 0) ? (
          <div className="artifact-graph-empty" data-testid="graph-empty-state">
            <div className="artifact-graph-empty-title">{g.emptyTitle}</div>
            <div className="artifact-graph-empty-sub">{g.emptySubtitle}</div>
          </div>
        ) : (
          <div
            className="artifact-graph-stage-inner"
            style={{
              width: layout.width * stageScale,
              height: layout.height * stageScale,
            }}
          >
            <div
              style={{
                position: 'relative',
                width: layout.width,
                height: layout.height,
                transform: stageScale === 1 ? undefined : `scale(${stageScale})`,
                transformOrigin: '0 0',
              }}
            >
              {/* Semantic Group Zones */}
              {layout.groups.map((grp) => (
                <div
                  key={grp.id}
                  className={`artifact-graph-group ${grp.isChanged ? 'is-step-changed' : ''}`}
                  data-testid={`graph-group-${grp.id}`}
                  data-group-tone={grp.tone}
                  style={{
                    left: grp.x,
                    top: grp.y,
                    width: grp.w,
                    height: grp.h,
                  }}
                >
                  <div className="artifact-graph-group-header">{grp.title}</div>
                </div>
              ))}

              {/* Orthogonal SVG Edges */}
              <svg
                className="artifact-graph-svg"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id={markerId}
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="currentColor" />
                  </marker>
                </defs>
                {layout.edges.map((edgeLayout) => {
                  const { edge } = edgeLayout;
                  const labelText = edge.label?.trim() || g.edgeLabels[edge.kind];
                  return (
                    <g
                      key={edge.id}
                      data-testid={`graph-edge-${edge.id}`}
                      data-edge-kind={edge.kind}
                      data-step-changed={edgeLayout.isChanged ? 'true' : 'false'}
                      style={{
                        color:
                          edge.kind === 'supports'
                            ? 'var(--ph-success)'
                            : edge.kind === 'refutes'
                              ? 'var(--ph-danger)'
                              : edge.kind === 'spawns'
                                ? 'var(--ph-warning)'
                                : edge.kind === 'evolves_to'
                                  ? '#a78bfa'
                                  : 'var(--ph-accent)',
                      }}
                    >
                      <path
                        d={edgeLayout.path}
                        className={`artifact-graph-edge-path ${edgeLayout.isChanged ? 'is-step-changed' : ''}`}
                        data-edge-kind={edge.kind}
                        markerEnd={`url(#${markerId})`}
                      />
                      {(!compact || edge.label || edge.kind === 'refutes') && (
                        <text
                          x={edgeLayout.labelX}
                          y={edgeLayout.labelY}
                          textAnchor="middle"
                          className="artifact-graph-edge-label"
                        >
                          {labelText}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* 6-State Interactive Nodes */}
              {layout.nodes.map((nodeLayout) => {
                const { node } = nodeLayout;
                const isSelected = selectedNodeId === node.id;
                const shouldPulse =
                  !windowHidden && !isHistorical && pulseNonce > 0 && nodeLayout.isChanged;
                return (
                  <button
                    key={shouldPulse ? `${node.id}-p${pulseNonce}` : node.id}
                    type="button"
                    className={[
                      'artifact-graph-node',
                      isSelected ? 'is-selected' : '',
                      nodeLayout.isChanged && isHistorical ? 'is-step-changed' : '',
                      shouldPulse ? 'is-live-pulsing' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-testid={`graph-node-${node.id}`}
                    data-node-id={node.id}
                    data-node-status={node.status}
                    data-step-changed={nodeLayout.isChanged ? 'true' : 'false'}
                    style={{
                      left: nodeLayout.x,
                      top: nodeLayout.y,
                      width: nodeLayout.w,
                      height: nodeLayout.h,
                    }}
                    onClick={() =>
                      setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
                    }
                  >
                    <div className="artifact-graph-node-head">
                      <span
                        className="artifact-graph-status-pill"
                        data-status={node.status}
                      >
                        <span aria-hidden="true">{STATUS_ICONS[node.status]}</span>
                        <span>{g.statusLabels[node.status]}</span>
                      </span>
                      <span className="artifact-graph-node-seq">#{node.updatedSeq}</span>
                    </div>
                    <div className="artifact-graph-node-title" title={node.title}>
                      {node.title}
                    </div>
                    {node.summary && (
                      <div className="artifact-graph-node-summary">{node.summary}</div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Slide-over Node Detail Drawer */}
        {selectedNode && (
          <aside
            className="artifact-graph-detail-panel"
            data-testid="graph-node-detail"
            data-node-id={selectedNode.id}
            data-node-status={selectedNode.status}
          >
            <div className="artifact-graph-detail-header">
              <div className="artifact-graph-detail-title-wrap">
                <span className="artifact-graph-status-pill" data-status={selectedNode.status}>
                  <span aria-hidden="true">{STATUS_ICONS[selectedNode.status]}</span>
                  <span>{g.statusLabels[selectedNode.status]}</span>
                </span>
                <h4 className="artifact-graph-detail-title">{selectedNode.title}</h4>
              </div>
              <button
                type="button"
                className="mini-btn"
                data-testid="graph-node-detail-close"
                aria-label={g.nodeDetailCloseAria}
                onClick={() => setSelectedNodeId(null)}
              >
                ×
              </button>
            </div>

            <div className="artifact-graph-detail-body">
              {selectedNode.summary && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeSummaryLabel}</div>
                  <div className="artifact-graph-detail-text">{selectedNode.summary}</div>
                </div>
              )}

              {selectedNode.evidence && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeEvidenceLabel}</div>
                  <div className="artifact-graph-detail-text">{selectedNode.evidence}</div>
                </div>
              )}

              {selectedNode.fileRef && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeFileRefLabel}</div>
                  <div className="artifact-graph-detail-ref-row">
                    <code className="artifact-graph-detail-code" title={selectedNode.fileRef}>
                      {selectedNode.fileRef}
                    </code>
                    <button
                      type="button"
                      className="artifact-graph-tool-btn"
                      onClick={() => void handleCopyFileRef(selectedNode.fileRef!)}
                    >
                      {copiedRef ? g.nodeCopiedRefBtn : g.nodeCopyRefBtn}
                    </button>
                  </div>
                </div>
              )}

              {isSafeArtifactUrl(selectedNode.url) && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeLinkLabel}</div>
                  <a
                    className="artifact-graph-tool-btn"
                    href={isSafeArtifactUrl(selectedNode.url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {g.nodeOpenLinkBtn} ↗
                  </a>
                </div>
              )}

              {selectedNode.history.length > 0 && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeHistoryLabel}</div>
                  <ul className="artifact-graph-history-list">
                    {selectedNode.history.map((entry, idx) => (
                      <li key={`${entry.seq}-${idx}`} className="artifact-graph-history-item">
                        <div className="artifact-graph-history-meta">
                          <span>{g.nodeHistoryStep(entry.seq)}</span>
                          {entry.status && (
                            <span
                              className="artifact-graph-status-pill"
                              data-status={entry.status}
                            >
                              {g.statusLabels[entry.status]}
                            </span>
                          )}
                        </div>
                        {entry.reason && (
                          <div className="artifact-graph-detail-text">
                            {g.nodeReasonPrefix}
                            {entry.reason}
                          </div>
                        )}
                        {entry.note && !entry.reason && (
                          <div className="artifact-graph-detail-text">{entry.note}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {onRequestFork && (
              <div className="artifact-graph-detail-footer">
                <button
                  type="button"
                  className="artifact-graph-fork-btn"
                  data-testid="graph-node-detail-fork-btn"
                  onClick={() =>
                    triggerFork({ id: selectedNode.id, title: selectedNode.title })
                  }
                >
                  ⑂ {g.forkFromNodeBtn}
                </button>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Time-Travel Replay Bar */}
      <div className="artifact-graph-replay-bar" data-testid="graph-replay-bar">
        <div className="artifact-graph-replay-controls">
          <button
            type="button"
            className={`artifact-graph-replay-btn ${isPlaying ? 'is-playing' : ''}`}
            data-testid="graph-replay-play-btn"
            aria-label={isPlaying ? g.replayPauseAria : g.replayPlayAria}
            disabled={totalSteps <= 1}
            onClick={handleTogglePlay}
          >
            {isPlaying ? '❚❚' : '▶'}
          </button>

          {mode === 'focus' && (
            <button
              type="button"
              className="artifact-graph-replay-btn"
              data-testid="graph-replay-speed-btn"
              data-speed={String(playbackSpeed)}
              title={g.replaySpeedTitle(`${playbackSpeed}×`)}
              disabled={totalSteps <= 1}
              onClick={() => setPlaybackSpeed((s) => (s === 1 ? 2 : 1))}
            >
              {playbackSpeed}×
            </button>
          )}

          <button
            type="button"
            className="artifact-graph-replay-btn"
            data-testid="graph-replay-prev-btn"
            aria-label={g.replayPrevAria}
            disabled={totalSteps <= 1 || currentStep <= 1}
            onClick={handleStepPrev}
          >
            ◀
          </button>

          <input
            type="range"
            className="artifact-graph-replay-slider"
            data-testid="graph-replay-slider"
            aria-label={g.replaySliderAria}
            min={totalSteps > 0 ? 1 : 0}
            max={Math.max(1, totalSteps)}
            step={1}
            value={currentStep}
            disabled={totalSteps <= 1}
            onChange={(e) => handleSliderChange(Number(e.target.value))}
          />

          <button
            type="button"
            className="artifact-graph-replay-btn"
            data-testid="graph-replay-next-btn"
            aria-label={g.replayNextAria}
            disabled={totalSteps <= 1 || currentStep >= totalSteps}
            onClick={handleStepNext}
          >
            ▶
          </button>

          <span className="artifact-graph-replay-counter" data-testid="graph-replay-counter">
            {g.stepCounter(currentStep, totalSteps)}
          </span>

          {isHistorical && (
            <button
              type="button"
              className="artifact-graph-historical-btn"
              data-testid="graph-replay-historical-btn"
              onClick={() => {
                setIsPlaying(false);
                setReplaySeq(null);
              }}
            >
              {g.replayingBadge} · {g.jumpToLatestBtn}
            </button>
          )}

          {onRequestFork && (
            <button
              type="button"
              className="artifact-graph-fork-btn"
              data-testid="graph-fork-btn"
              disabled={totalSteps === 0}
              onClick={() => triggerFork(null)}
            >
              ⑂ {compact ? g.forkFromStepShortBtn : g.forkFromStepBtn(currentStep)}
            </button>
          )}
        </div>

        {(stepCaption || (layout && layout.rejectedHiddenCount > 0)) && (
          <div className="artifact-graph-replay-caption-row">
            <span
              className="artifact-graph-replay-caption"
              data-testid="graph-replay-caption"
              title={stepCaption}
            >
              {stepCaption}
            </span>
            {layout && layout.rejectedHiddenCount > 0 && (
              <span className="artifact-graph-node-seq">
                {g.rejectedHiddenSummary(layout.rejectedHiddenCount)}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
