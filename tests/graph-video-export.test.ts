import { describe, expect, it } from 'vitest';
import { computeGraphFitTransform } from '@features/artifacts/graph/model/artifactGraph';
import { pickSupportedVideoMimeType } from '@features/artifacts/video-export/model/graphVideo/encoder';
import {
  buildGraphVideoFilename,
  planGraphVideoKeyframes,
  resolveGraphVideoPalette,
} from '@features/artifacts/video-export/model/graphVideo/planner';
import type { GraphArtifactSnapshot, GraphOpRecord } from '@contracts';
import { enUS } from '@shared/i18n/en-US';
import { zhCN } from '@shared/i18n/zh-CN';
import type { ThemeId } from '@shared/theme/tokens';

function makeRichSnapshot(): GraphArtifactSnapshot {
  const ops: GraphOpRecord[] = [
    // Same-millisecond batch of 3 group declarations -> should aggregate into 1 keyframe
    {
      seq: 1,
      branchId: 'main',
      ts: 1_700_000_001_000,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-scope', title: 'Scoping', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1_700_000_001_005,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-design', title: 'Design', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1_700_000_001_010,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-verify', title: 'Verification', tone: 'success' },
    },
    // Node + immediate edge in same millisecond -> aggregate cleanly
    {
      seq: 4,
      branchId: 'main',
      ts: 1_700_000_002_000,
      actor: 'Agent',
      note: 'Identify root cause hypothesis',
      op: {
        op: 'add_node',
        id: 'n-h1',
        title: 'Hypothesis A',
        summary: 'Initial suspicion on cache eviction',
        status: 'exploring',
        groupId: 'g-scope',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1_700_000_003_000,
      actor: 'Agent',
      op: {
        op: 'add_node',
        id: 'n-h2',
        title: 'Hypothesis B',
        summary: 'Connection pool exhaustion under burst',
        status: 'active',
        groupId: 'g-design',
        fileRef: 'src/pool.rs:42',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1_700_000_003_012,
      actor: 'Agent',
      op: {
        op: 'add_edge',
        from: 'n-h1',
        to: 'n-h2',
        kind: 'leads_to',
        label: 'pivot',
      },
    },
    // Node status transition -> must get its own dedicated pause keyframe
    {
      seq: 7,
      branchId: 'main',
      ts: 1_700_000_003_020,
      actor: 'Agent',
      op: {
        op: 'update_node',
        id: 'n-h1',
        status: 'rejected',
        reason: 'Cache hit rate stayed 99.4%',
      },
    },
    // Milestone -> must ALWAYS be preserved with extra dwell weight
    {
      seq: 8,
      branchId: 'main',
      ts: 1_700_000_003_025,
      actor: 'Agent',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Confirmed',
        summary: 'Pool limit verified under load replay',
      },
    },
    // Final decision node + edge
    {
      seq: 9,
      branchId: 'main',
      ts: 1_700_000_005_000,
      actor: 'Agent',
      note: 'Adopt adaptive pool sizing',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Adaptive Pool Cap',
        summary: 'Raise max connections and add backpressure',
        status: 'decided',
        groupId: 'g-verify',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1_700_000_005_010,
      actor: 'Agent',
      op: {
        op: 'add_edge',
        from: 'n-h2',
        to: 'n-fix',
        kind: 'supports',
        label: 'verified',
      },
    },
  ];

  return {
    artifactId: 'incident-root-cause',
    activeBranchId: 'main',
    branches: [{ branchId: 'main', title: 'main', createdAt: 1_700_000_000_000 }],
    opsByBranch: { main: ops },
    projection: {
      artifactId: 'incident-root-cause',
      branchId: 'main',
      stepSeq: 0,
      totalSteps: 0,
      groups: [],
      nodes: [],
      edges: [],
      milestones: [],
      lastStep: null,
      changedNodeIds: [],
      changedEdgeIds: [],
      changedGroupIds: [],
    },
  };
}

describe('L1: Living Graph Video Export Planner & MIME Probing', () => {
  it('aggregates same-batch ops while preserving milestones, status transitions, and final 1.2s freeze', () => {
    const snapshot = makeRichSnapshot();
    const plan = planGraphVideoKeyframes(snapshot, {
      title: 'Incident Root Cause',
      speed: 1,
      locale: 'en-US',
    });

    expect(plan.totalSteps).toBe(10);
    // 10 raw ops compress into fewer keyframes (3 groups -> 1, node+edge -> 1, etc.)
    expect(plan.keyframes.length).toBeLessThan(10);
    expect(plan.keyframes.length).toBeGreaterThanOrEqual(5);

    // First keyframe aggregates all 3 group declarations (seq 1..3)
    expect(plan.keyframes[0].startSeq).toBe(1);
    expect(plan.keyframes[0].endSeq).toBe(3);
    expect(plan.keyframes[0].changedGroupIds).toEqual(['g-scope', 'g-design', 'g-verify']);

    // Node + immediate edge (seq 5..6) aggregate cleanly
    const nodeEdgeKf = plan.keyframes.find((kf) => kf.startSeq === 5 && kf.endSeq === 6);
    expect(nodeEdgeKf).toBeDefined();
    expect(nodeEdgeKf?.changedNodeIds).toContain('n-h2');
    expect(nodeEdgeKf?.changedEdgeIds.length).toBe(1);

    // Status transition (seq 7) is isolated with longer hold than a normal step
    const statusKf = plan.keyframes.find((kf) => kf.stepSeq === 7);
    expect(statusKf).toBeDefined();
    expect(statusKf?.hasStatusTransition).toBe(true);
    expect(statusKf!.holdMs).toBeGreaterThan(plan.keyframes[0].holdMs);

    // Milestone (seq 8) is preserved with the longest dwell weight
    const milestoneKf = plan.keyframes.find((kf) => kf.stepSeq === 8);
    expect(milestoneKf).toBeDefined();
    expect(milestoneKf?.milestone?.title).toBe('Root Cause Confirmed');
    expect(milestoneKf!.holdMs).toBeGreaterThan(statusKf!.holdMs);
    expect(milestoneKf?.caption).toContain('Root Cause Confirmed');

    // Final keyframe reaches seq 10 and freezes >= 1200ms at 1x
    const lastKf = plan.keyframes[plan.keyframes.length - 1];
    expect(lastKf.stepSeq).toBe(10);
    expect(lastKf.holdMs).toBeGreaterThanOrEqual(1200);
  });

  it('scales total duration monotonically across 1x, 1.5x, and 2x speeds', () => {
    const snapshot = makeRichSnapshot();
    const p1 = planGraphVideoKeyframes(snapshot, { speed: 1, locale: 'en-US' });
    const p15 = planGraphVideoKeyframes(snapshot, { speed: 1.5, locale: 'en-US' });
    const p2 = planGraphVideoKeyframes(snapshot, { speed: 2, locale: 'en-US' });

    expect(p1.keyframes.length).toBe(p15.keyframes.length);
    expect(p15.keyframes.length).toBe(p2.keyframes.length);
    expect(p2.totalDurationMs).toBeLessThan(p15.totalDurationMs);
    expect(p15.totalDurationMs).toBeLessThan(p1.totalDurationMs);
  });

  it('locks a single unified final world bounding box across all keyframes to prevent camera jumps', () => {
    const snapshot = makeRichSnapshot();
    const plan = planGraphVideoKeyframes(snapshot, { locale: 'en-US' });

    expect(plan.worldBounds.width).toBeGreaterThan(0);
    expect(plan.worldBounds.height).toBeGreaterThan(0);

    const lockedCamera = computeGraphFitTransform(
      960,
      432,
      plan.worldBounds.width,
      plan.worldBounds.height,
      { padding: 24, maxScale: 1.15, minScale: 0.24 },
    );

    for (const kf of plan.keyframes) {
      expect(kf.layout.width).toBeLessThanOrEqual(plan.worldBounds.width);
      expect(kf.layout.height).toBeLessThanOrEqual(plan.worldBounds.height);
      expect(kf.layout.direction).toBe(plan.worldBounds.direction);

      // Camera transform computed from plan.worldBounds is identical for every keyframe
      const frameCam = computeGraphFitTransform(
        960,
        432,
        plan.worldBounds.width,
        plan.worldBounds.height,
        { padding: 24, maxScale: 1.15, minScale: 0.24 },
      );
      expect(frameCam).toEqual(lockedCamera);
    }
  });

  it('handles empty graph and single-step graph edge cases gracefully', () => {
    const emptySnapshot: GraphArtifactSnapshot = {
      artifactId: 'empty-graph',
      activeBranchId: 'main',
      branches: [{ branchId: 'main', title: 'main', createdAt: 1 }],
      opsByBranch: { main: [] },
      projection: {
        artifactId: 'empty-graph',
        branchId: 'main',
        stepSeq: 0,
        totalSteps: 0,
        groups: [],
        nodes: [],
        edges: [],
        milestones: [],
        lastStep: null,
        changedNodeIds: [],
        changedEdgeIds: [],
        changedGroupIds: [],
      },
    };
    const emptyPlan = planGraphVideoKeyframes(emptySnapshot, { locale: 'zh-CN' });
    expect(emptyPlan.totalSteps).toBe(0);
    expect(emptyPlan.keyframes).toEqual([]);
    expect(emptyPlan.totalDurationMs).toBe(0);

    const singleSnapshot: GraphArtifactSnapshot = {
      ...emptySnapshot,
      artifactId: 'single-step-graph',
      opsByBranch: {
        main: [
          {
            seq: 1,
            branchId: 'main',
            ts: 1000,
            note: 'Initial discovery',
            op: {
              op: 'add_node',
              id: 'n-only',
              title: 'Single Node',
              status: 'verified',
            },
          },
        ],
      },
    };
    const singlePlan = planGraphVideoKeyframes(singleSnapshot, { speed: 1, locale: 'zh-CN' });
    expect(singlePlan.totalSteps).toBe(1);
    expect(singlePlan.keyframes).toHaveLength(1);
    expect(singlePlan.keyframes[0].stepSeq).toBe(1);
    expect(singlePlan.keyframes[0].holdMs).toBeGreaterThanOrEqual(1200);
    expect(singlePlan.keyframes[0].caption).toBe('Initial discovery');
  });

  it('probes MediaRecorder MIME types in strict MP4-first, WebM-fallback priority', () => {
    expect(
      pickSupportedVideoMimeType((m) => m === 'video/mp4;codecs=avc1.42E01E' || m === 'video/webm'),
    ).toEqual({ mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' });

    expect(
      pickSupportedVideoMimeType((m) => m === 'video/mp4' || m === 'video/webm;codecs=vp9'),
    ).toEqual({ mimeType: 'video/mp4', extension: 'mp4' });

    expect(
      pickSupportedVideoMimeType(
        (m) => m === 'video/webm;codecs=vp9' || m === 'video/webm;codecs=vp8',
      ),
    ).toEqual({ mimeType: 'video/webm;codecs=vp9', extension: 'webm' });

    expect(
      pickSupportedVideoMimeType((m) => m === 'video/webm;codecs=vp8' || m === 'video/webm'),
    ).toEqual({ mimeType: 'video/webm;codecs=vp8', extension: 'webm' });

    expect(pickSupportedVideoMimeType((m) => m === 'video/webm')).toEqual({
      mimeType: 'video/webm',
      extension: 'webm',
    });

    expect(pickSupportedVideoMimeType(() => false)).toBeNull();
  });

  it('builds safe path-traversal-proof export filenames', () => {
    expect(buildGraphVideoFilename('incident-root-cause', 'main', 'mp4')).toBe(
      'incident-root-cause-replay.mp4',
    );
    expect(buildGraphVideoFilename('root-cause-replay', 'main', 'mp4')).toBe(
      'root-cause-replay.mp4',
    );
    expect(buildGraphVideoFilename('incident-root-cause', 'fork-1', 'webm')).toBe(
      'incident-root-cause-fork-1-replay.webm',
    );
    expect(buildGraphVideoFilename('../evil/../../path', 'main', 'mp4')).toBe(
      'evil-path-replay.mp4',
    );
    expect(buildGraphVideoFilename('   ', 'main', 'webm')).toBe('living-graph-replay.webm');
  });

  it('resolves complete theme palettes for all four themes and maintains clean bilingual copy', () => {
    const themeIds: ThemeId[] = ['obsidian', 'paper', 'slate', 'amber'];
    for (const id of themeIds) {
      const palette = resolveGraphVideoPalette(null, id);
      expect(palette.surface).toBeTruthy();
      expect(palette.surfaceElevated).toBeTruthy();
      expect(palette.accent).toBeTruthy();
      expect(palette.textPrimary).toBeTruthy();
    }

    const forbiddenJargon = ['MediaRecorder', '--ph-', '0 FPS', 'OffscreenCanvas', 'IPC'];
    for (const dict of [zhCN.artifactGraph.videoExport, enUS.artifactGraph.videoExport]) {
      const strings = [
        dict.exportBtn,
        dict.exportBtnTitle,
        dict.exportingProgress(3, 10),
        dict.cancelBtn,
        dict.doneMessage('demo-replay.mp4'),
        dict.revealFolderBtn,
        dict.unsupportedSummary,
        dict.unsupportedSuggestion,
        dict.emptySummary,
        dict.emptySuggestion,
        dict.failedSummary,
        dict.failedSuggestion,
      ];
      for (const s of strings) {
        expect(s.trim().length).toBeGreaterThan(0);
        for (const jargon of forbiddenJargon) {
          expect(s).not.toContain(jargon);
        }
      }
    }
  });
});
