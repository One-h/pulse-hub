import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  computeGraphLayout,
  computeGraphStepMotionMeta,
  deriveGraphEdgeId,
  projectGraphAtStep,
} from '@features/artifacts/graph/model/artifactGraph';
import { ArtifactGraphCard } from '@features/artifacts/graph/components/ArtifactGraphCard';
import type { GraphArtifactSnapshot, GraphBranchMeta, GraphOpRecord } from '@contracts';
import {
  advanceGraphMotionTracker,
  createInitialGraphMotionTracker,
} from '@features/artifacts/graph/hooks/useGraphLiveMotion';
import { I18nProvider } from '@shared/i18n';

function makeMotionSnapshot(): GraphArtifactSnapshot {
  const mainBranch: GraphBranchMeta = {
    branchId: 'main',
    title: 'main',
    createdAt: 1_700_000_000_000,
  };
  const ops: GraphOpRecord[] = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-triage', title: 'Triage', tone: 'warning' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 2000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-triage', title: 'Incident Triage', tone: 'danger' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 3000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-alert',
        title: 'P99 Latency Spike',
        summary: 'Checkout latency jumped above 4s',
        status: 'exploring',
        groupId: 'g-triage',
      },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 4000,
      actor: 'Claude Code',
      note: 'Only enriched evidence without changing status',
      op: {
        op: 'update_node',
        id: 'n-alert',
        summary: 'Confirmed across eu-west pods',
        evidence: 'p99=4210ms',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 5000,
      actor: 'Claude Code',
      note: 'Escalated to active incident',
      op: {
        op: 'update_node',
        id: 'n-alert',
        status: 'active',
        reason: 'Reproduced under synthetic load',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 6000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-root', title: 'Root Cause', tone: 'accent' },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 7000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-pool',
        title: 'DB Pool Saturation',
        status: 'exploring',
        groupId: 'g-root',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 8000,
      actor: 'Claude Code',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-pool',
        kind: 'leads_to',
        label: 'inspect',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 9000,
      actor: 'Claude Code',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-pool',
        kind: 'leads_to',
        label: 'root cause',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 10000,
      actor: 'Claude Code',
      note: 'Verified pool exhaustion via pg_stat_activity',
      op: {
        op: 'update_node',
        id: 'n-pool',
        status: 'verified',
        evidence: 'waiting=48, active=32/32',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 11000,
      actor: 'Claude Code',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Confirmed',
        summary: 'Ready to apply connection pool fix',
      },
    },
  ];

  const base = {
    artifactId: 'motion-test-graph',
    activeBranchId: 'main',
    branches: [mainBranch],
    opsByBranch: { main: ops },
  };
  return {
    ...base,
    projection: projectGraphAtStep(base, 'main'),
  };
}

describe('Living Graph Live & Replay Motion Metadata, Tracker & 0-FPS Gating (Issue #289)', () => {
  it('classifies added groups/nodes, status transitions, non-status updates, added/changed edges, and milestones accurately per step', () => {
    const snap = makeMotionSnapshot();
    const edgeId = deriveGraphEdgeId('n-alert', 'n-pool', 'leads_to');

    // Step 1: new group added
    const s1 = computeGraphStepMotionMeta(projectGraphAtStep(snap, 'main', 1));
    expect(s1.addedGroupIds).toEqual(['g-triage']);
    expect(s1.addedNodeIds).toEqual([]);
    expect(s1.statusChangedNodeIds).toEqual([]);
    expect(s1.isMilestoneStep).toBe(false);

    // Step 2: existing group updated (NOT newly added)
    const s2 = computeGraphStepMotionMeta(projectGraphAtStep(snap, 'main', 2));
    expect(s2.addedGroupIds).toEqual([]);

    // Step 3: new node added
    const s3 = computeGraphStepMotionMeta(projectGraphAtStep(snap, 'main', 3));
    expect(s3.addedNodeIds).toEqual(['n-alert']);
    expect(s3.statusChangedNodeIds).toEqual([]);

    // Step 4: existing node updated WITHOUT status transition
    const p4 = projectGraphAtStep(snap, 'main', 4);
    const s4 = computeGraphStepMotionMeta(p4);
    expect(s4.addedNodeIds).toEqual([]);
    expect(s4.statusChangedNodeIds).toEqual([]);
    const l4 = computeGraphLayout(p4, { direction: 'LR' });
    const nAlert4 = l4.nodes.find((n) => n.node.id === 'n-alert')!;
    expect(nAlert4.isChanged).toBe(true);
    expect(nAlert4.isAdded).toBe(false);
    expect(nAlert4.isStatusChanged).toBe(false);

    // Step 5: existing node transitions exploring -> active
    const p5 = projectGraphAtStep(snap, 'main', 5);
    const s5 = computeGraphStepMotionMeta(p5);
    expect(s5.addedNodeIds).toEqual([]);
    expect(s5.statusChangedNodeIds).toEqual(['n-alert']);
    const l5 = computeGraphLayout(p5, { direction: 'TB' });
    const nAlert5 = l5.nodes.find((n) => n.node.id === 'n-alert')!;
    expect(nAlert5.isStatusChanged).toBe(true);
    expect(nAlert5.isAdded).toBe(false);

    // Step 8: new edge added
    const p8 = projectGraphAtStep(snap, 'main', 8);
    const s8 = computeGraphStepMotionMeta(p8);
    expect(s8.addedEdgeKeys).toEqual([edgeId]);
    expect(s8.changedEdgeKeys).toEqual([edgeId]);
    const l8 = computeGraphLayout(p8, { direction: 'LR' });
    expect(l8.edges[0].isAdded).toBe(true);
    expect(l8.edges[0].isChanged).toBe(true);

    // Step 9: existing edge label updated (changed but not newly added)
    const p9 = projectGraphAtStep(snap, 'main', 9);
    const s9 = computeGraphStepMotionMeta(p9);
    expect(s9.addedEdgeKeys).toEqual([]);
    expect(s9.changedEdgeKeys).toEqual([edgeId]);

    // Step 10: existing node transitions exploring -> verified
    const s10 = computeGraphStepMotionMeta(projectGraphAtStep(snap, 'main', 10));
    expect(s10.addedNodeIds).toEqual([]);
    expect(s10.statusChangedNodeIds).toEqual(['n-pool']);

    // Step 11: milestone reached
    const s11 = computeGraphStepMotionMeta(projectGraphAtStep(snap, 'main', 11));
    expect(s11.isMilestoneStep).toBe(true);
    expect(s11.activeMilestone?.title).toBe('Root Cause Confirmed');
    expect(s11.addedNodeIds).toEqual([]);
    expect(s11.statusChangedNodeIds).toEqual([]);
  });

  it('captures multi-op forward live batch deltas across group/node/edge/status/milestone without false status-change on newly added nodes', () => {
    const snap = makeMotionSnapshot();
    const edgeId = deriveGraphEdgeId('n-alert', 'n-pool', 'leads_to');

    // Jump from Step 4 -> Step 11 in a single live patch batch:
    // - n-alert existed at Step 4 (exploring) and became active -> statusChangedNodeIds
    // - g-root was created at Step 6 -> addedGroupIds
    // - n-pool was created at Step 7 (exploring) AND verified at Step 10 -> strictly addedNodeIds (NOT statusChangedNodeIds)
    // - edge n-alert->n-pool created at Step 8 -> addedEdgeKeys & changedEdgeKeys
    // - milestone reached at Step 11 -> isMilestoneStep
    const p4 = projectGraphAtStep(snap, 'main', 4);
    const p11 = projectGraphAtStep(snap, 'main', 11);
    const batchMeta = computeGraphStepMotionMeta(p11, p4);

    expect(batchMeta.addedGroupIds).toEqual(['g-root']);
    expect(batchMeta.addedNodeIds).toEqual(['n-pool']);
    expect(batchMeta.statusChangedNodeIds).toEqual(['n-alert']);
    expect(batchMeta.addedEdgeKeys).toEqual([edgeId]);
    expect(batchMeta.changedEdgeKeys).toEqual([edgeId]);
    expect(batchMeta.isMilestoneStep).toBe(true);
    expect(batchMeta.activeMilestone?.title).toBe('Root Cause Confirmed');

    // Backward scrub (Step 11 -> Step 10) falls back to single-step metadata at Step 10
    const p10 = projectGraphAtStep(snap, 'main', 10);
    const backwardMeta = computeGraphStepMotionMeta(p10, p11);
    expect(backwardMeta.statusChangedNodeIds).toEqual(['n-pool']);
    expect(backwardMeta.addedNodeIds).toEqual([]);
    expect(backwardMeta.isMilestoneStep).toBe(false);
  });

  it('advances motion tracker strictly on same-branch step changes and resets cleanly under windowHidden/reduced-motion', () => {
    const snap = makeMotionSnapshot();
    const p3 = projectGraphAtStep(snap, 'main', 3);
    const p5 = projectGraphAtStep(snap, 'main', 5);
    const p8 = projectGraphAtStep(snap, 'main', 8);

    // Initial static mount stays at epoch 0 (0 FPS idle)
    const t0 = createInitialGraphMotionTracker(p3);
    expect(t0.motionEpoch).toBe(0);
    expect(t0.previousProjection).toBeNull();

    // Same projection reference -> no-op
    expect(advanceGraphMotionTracker(t0, p3, false)).toBe(t0);

    // Step 3 -> Step 5 advances epoch to 1 and remembers p3
    const t1 = advanceGraphMotionTracker(t0, p5, false);
    expect(t1.motionEpoch).toBe(1);
    expect(t1.previousProjection).toBe(p3);

    // Same step re-render (e.g. hover/select) preserves epoch 1
    const t1Same = advanceGraphMotionTracker(t1, p5, false);
    expect(t1Same).toBe(t1);

    // Disable motion (windowHidden or prefers-reduced-motion) -> resets epoch to 0
    const tHidden = advanceGraphMotionTracker(t1, p8, true);
    expect(tHidden.motionEpoch).toBe(0);
    expect(tHidden.previousProjection).toBeNull();
    expect(tHidden.stepSeq).toBe(8);

    // Returning from hidden at the same step MUST NOT replay stale animations
    const tVisibleAgain = advanceGraphMotionTracker(tHidden, p8, false);
    expect(tVisibleAgain.motionEpoch).toBe(0);

    // Branch change resets epoch to 0
    const otherBranchProj = { ...p8, branchId: 'fork-1' };
    const tBranch = advanceGraphMotionTracker(t1, otherBranchProj, false);
    expect(tBranch.motionEpoch).toBe(0);
    expect(tBranch.previousProjection).toBeNull();
  });

  it('renders ArtifactGraphCard motion attributes, milestone badges, and windowHidden disabled state cleanly in both locales', () => {
    const snap = makeMotionSnapshot();
    const state = {
      title: 'Incident Trace',
      graph: snap,
    };

    const visibleFocusEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(ArtifactGraphCard, {
          widgetId: 'w-graph',
          artifactId: snap.artifactId,
          title: 'Incident Trace',
          widgetState: state,
          mode: 'focus',
          windowHidden: false,
        }),
      ),
    );
    expect(visibleFocusEn).toContain('data-graph-motion-disabled="false"');
    expect(visibleFocusEn).toContain('data-graph-window-hidden="false"');
    expect(visibleFocusEn).toContain('data-graph-milestone-step="true"');
    expect(visibleFocusEn).toContain('data-testid="graph-milestone-badge"');
    expect(visibleFocusEn).toContain('Milestone');
    expect(visibleFocusEn).toContain('--graph-x:');
    expect(visibleFocusEn).toContain('--graph-y:');
    // Initial static render stays 0 FPS (no entrance/ripple/edge-grow classes)
    expect(visibleFocusEn).not.toContain('is-motion-entering');
    expect(visibleFocusEn).not.toContain('is-edge-growing');
    expect(visibleFocusEn).not.toContain('artifact-graph-status-ripple');

    const hiddenCardZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(ArtifactGraphCard, {
          widgetId: 'w-graph',
          artifactId: snap.artifactId,
          title: '故障推演',
          widgetState: state,
          mode: 'card',
          windowHidden: true,
        }),
      ),
    );
    expect(hiddenCardZh).toContain('is-motion-disabled');
    expect(hiddenCardZh).toContain('data-graph-motion-disabled="true"');
    expect(hiddenCardZh).toContain('data-graph-window-hidden="true"');
    expect(hiddenCardZh).toContain('data-testid="graph-milestone-badge"');
    expect(hiddenCardZh).toContain('里程碑');
    expect(hiddenCardZh).not.toContain('is-milestone-entering');
  });

  it('enforces strict 0-FPS one-shot CSS rules, reduced-motion media query, and zero rAF loops', () => {
    const rootDir = process.cwd();
    const cssText = fs.readFileSync(
      path.join(rootDir, 'src/features/artifacts/graph/components/artifact-graph.css'),
      'utf8',
    );
    const cardText = fs.readFileSync(
      path.join(rootDir, 'src/features/artifacts/graph/components/ArtifactGraphCard.tsx'),
      'utf8',
    );
    const hookText = fs.readFileSync(
      path.join(rootDir, 'src/features/artifacts/graph/hooks/useGraphLiveMotion.ts'),
      'utf8',
    );

    // Zero infinite CSS animations (strict 0 FPS after one-shot completion)
    expect(/\binfinite\b/i.test(cssText)).toBe(false);

    // Zero requestAnimationFrame calls in graph card and motion hook
    expect(/\brequestAnimationFrame\s*\(/.test(cardText)).toBe(false);
    expect(/\brequestAnimationFrame\s*\(/.test(hookText)).toBe(false);

    // Required keyframes, reduced-motion, windowHidden disabled, and zero-lag pan overrides
    expect(cssText).toContain('@keyframes artifact-graph-enter');
    expect(cssText).toContain('@keyframes artifact-graph-edge-grow');
    expect(cssText).toContain('@keyframes artifact-graph-edge-pulse-flow');
    expect(cssText).toContain('@keyframes artifact-graph-status-ripple-expand');
    expect(cssText).toContain('@keyframes artifact-graph-milestone-glow');
    expect(cssText).toContain('.artifact-graph-root.is-motion-disabled');
    expect(cssText).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cssText).toContain('.artifact-graph-viewport-layer.is-panning .artifact-graph-group');
  });
});
