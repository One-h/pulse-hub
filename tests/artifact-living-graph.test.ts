import { describe, expect, it, vi } from 'vitest';
import {
  buildPreviewTruncatedForkContext,
  computeGraphLayout,
  createPreviewForkBranchInSnapshot,
  extractGraphSnapshotFromState,
  formatGraphStepCaption,
  projectGraphAtStep,
  resolveBranchOps,
} from '../src/canvas-runtime/artifactGraph';
import { extractArtifactCopyText } from '../src/canvas-runtime/artifactDeliverables';
import type { GraphArtifactSnapshot, GraphBranchMeta, GraphOpRecord } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { dispatchHubSystemEvent } from '../src/hooks/useBusEvents';
import { enUS } from '@shared/i18n/en-US';
import { zhCN } from '@shared/i18n/zh-CN';

function makeSampleSnapshot(): GraphArtifactSnapshot {
  const mainBranch: GraphBranchMeta = {
    branchId: 'main',
    title: 'main',
    createdAt: 1_700_000_000_000,
  };
  const mainOps: GraphOpRecord[] = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-sym', title: 'Symptoms', tone: 'warning' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 2000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-hypo', title: 'Hypotheses', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 3000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-sym',
        title: 'API P99 latency 4.2s',
        status: 'blocked',
        groupId: 'g-sym',
        evidence: 'p99=4210ms',
      },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 4000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-redis',
        title: 'Redis lock contention',
        status: 'exploring',
        groupId: 'g-hypo',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 5000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-sym', to: 'n-redis', kind: 'leads_to', label: 'suspect' },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 6000,
      actor: 'Claude Code',
      note: 'Ruled out Redis lock contention',
      op: {
        op: 'update_node',
        id: 'n-redis',
        status: 'rejected',
        reason: 'Lock wait < 2ms',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 7000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-db',
        title: 'DB connection pool exhausted',
        status: 'blocked',
        groupId: 'g-hypo',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 8000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-redis', to: 'n-db', kind: 'refutes', label: 'pivot' },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 9000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-future-fix',
        title: 'Increase pool to 64',
        summary: 'POST_STEP_7_CONCLUSION',
        status: 'decided',
        groupId: 'g-hypo',
      },
    },
  ];

  const base = {
    artifactId: 'debug-latency',
    activeBranchId: 'main',
    branches: [mainBranch],
    opsByBranch: { main: mainOps },
  };
  return {
    ...base,
    projection: projectGraphAtStep(base, 'main'),
  };
}

describe('Living Graph deterministic projection, layout, replay & fork isolation', () => {
  it('projects historical steps deterministically and isolates > K operations', () => {
    const snap = makeSampleSnapshot();

    const step6 = projectGraphAtStep(snap, 'main', 6);
    expect(step6.stepSeq).toBe(6);
    expect(step6.totalSteps).toBe(9);
    expect(step6.nodes?.map((n) => n.id)).toEqual(['n-sym', 'n-redis']);
    expect(step6.nodes?.find((n) => n.id === 'n-redis')?.status).toBe('rejected');
    expect(step6.changedNodeIds).toEqual(['n-redis']);

    const step9 = projectGraphAtStep(snap, 'main', 9);
    expect(step9.nodes?.map((n) => n.id)).toEqual(['n-sym', 'n-redis', 'n-db', 'n-future-fix']);
  });

  it('inherits ancestor ops 1..=forkedFromSeq across multi-level branches without leaking parent > K', () => {
    const snap = makeSampleSnapshot();
    const fork1 = createPreviewForkBranchInSnapshot(snap, {
      fromBranch: 'main',
      fromSeq: 6,
      focusNodeId: 'n-redis',
      title: 'Read Replica Split',
      direction: 'Verify replica routing instead of pool resize',
    });

    expect(fork1.branch.branchId).toBe('fork-1');
    expect(fork1.branch.forkedFromBranch).toBe('main');
    expect(fork1.branch.forkedFromSeq).toBe(6);

    // Truncated context strictly excludes Step 7..9 nodes & conclusions
    expect(fork1.truncatedContext).toContain('API P99 latency 4.2s');
    expect(fork1.truncatedContext).toContain('Redis lock contention');
    expect(fork1.truncatedContext).toContain('Lock wait < 2ms');
    expect(fork1.truncatedContext).not.toContain('DB connection pool exhausted');
    expect(fork1.truncatedContext).not.toContain('POST_STEP_7_CONCLUSION');

    // Resolved ops for fork-1 include main[1..=6] + fork-1 ops (>= 7), never main[7..=9]
    const resolvedForkOps = resolveBranchOps(
      fork1.nextSnapshot.branches ?? [],
      fork1.nextSnapshot.opsByBranch ?? {},
      'fork-1',
    );
    expect(resolvedForkOps.slice(0, 6).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fork1.nextSnapshot.projection.nodes?.some((n) => n.id === 'n-future-fix')).toBe(false);
    expect(fork1.nextSnapshot.projection.nodes?.some((n) => n.id === 'fork-start-fork-1')).toBe(
      true,
    );

    // Build explicit context check helper
    const projAt6 = projectGraphAtStep(snap, 'main', 6);
    const ctx = buildPreviewTruncatedForkContext(projAt6, fork1.branch, 'n-redis', 'Explore CDN');
    expect(ctx).toContain('branchId="fork-1"');
    expect(ctx).not.toContain('POST_STEP_7_CONCLUSION');
  });

  it('lays out semantic group zones and nodes without overlaps and supports collapsing rejected nodes', () => {
    const snap = makeSampleSnapshot();
    const fullLayout = computeGraphLayout(snap.projection, { hideRejected: false, compact: false });
    expect(fullLayout.groups.length).toBe(2);
    expect(fullLayout.nodes.length).toBe(4);
    expect(fullLayout.rejectedTotalCount).toBe(1);
    expect(fullLayout.rejectedHiddenCount).toBe(0);
    expect(fullLayout.edges.every((e) => e.path.startsWith('M '))).toBe(true);

    // Ensure no two node bounding boxes overlap
    for (let i = 0; i < fullLayout.nodes.length; i += 1) {
      for (let j = i + 1; j < fullLayout.nodes.length; j += 1) {
        const a = fullLayout.nodes[i];
        const b = fullLayout.nodes[j];
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }

    const collapsedLayout = computeGraphLayout(snap.projection, {
      hideRejected: true,
      compact: false,
    });
    expect(collapsedLayout.nodes.some((n) => n.node.status === 'rejected')).toBe(false);
    expect(collapsedLayout.rejectedHiddenCount).toBe(1);
  });

  it('extracts copyable markdown summary and formats bilingual step captions', () => {
    const snap = makeSampleSnapshot();
    const state = { title: 'Latency Debug', graph: snap };
    expect(extractGraphSnapshotFromState(state)?.artifactId).toBe('debug-latency');

    const bundle: Pick<WidgetBundleDto, 'package'> = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.artifact.debug-latency',
          name: 'Latency Debug',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 560, h: 420 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          artifact: {
            kind: 'graph',
            artifactId: 'debug-latency',
            version: 1,
          },
        },
      },
    };
    const copied = extractArtifactCopyText(bundle, state);
    expect(copied).toContain('# Latency Debug');
    expect(copied).toContain('API P99 latency 4.2s');
    expect(copied).toContain('Redis lock contention');

    const step6 = snap.opsByBranch?.main[5];
    expect(formatGraphStepCaption(step6, 'zh-CN')).toContain('第 6 步');
    expect(formatGraphStepCaption(step6, 'en-US')).toContain('Step 6');
  });

  it('handles hub.graph.patched in-place without triggering full widget reload', async () => {
    const applyGraphPatch = vi.fn(() => true);
    const loadWidgets = vi.fn(async () => {});
    const loadAcpSessions = vi.fn(async () => {});

    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.graph.patched',
        payload: {
          action: 'patched',
          widgetId: 'com.pulsehub.artifact.debug-latency',
          state: { title: 'Updated' },
        },
        ts: Date.now(),
        source: 'mcp:canvas_graph_patch',
      },
      {
        applyHitlSnapshot: vi.fn(),
        applyGraphPatch,
        loadCanvases: vi.fn(async () => {}),
        loadWidgets,
        loadAcpSessions,
        refreshNotificationData: vi.fn(async () => {}),
      },
    );

    expect(handled).toBe(true);
    expect(applyGraphPatch).toHaveBeenCalledWith('com.pulsehub.artifact.debug-latency', {
      title: 'Updated',
    });
    expect(loadWidgets).not.toHaveBeenCalled();
    expect(loadAcpSessions).not.toHaveBeenCalled();
  });

  it('keeps en-US graph dictionary free of Chinese characters and default UI free of internal jargon', () => {
    const enValues: string[] = [];
    const zhValues: string[] = [];
    const collect = (obj: unknown, out: string[]) => {
      if (typeof obj === 'string') {
        out.push(obj);
      } else if (typeof obj === 'function') {
        // invoke sample signature with safe placeholders
        const sample = (obj as (...args: unknown[]) => unknown)('main', 3, 'Node A');
        if (typeof sample === 'string') out.push(sample);
      } else if (obj && typeof obj === 'object') {
        for (const val of Object.values(obj)) {
          collect(val, out);
        }
      }
    };
    collect(enUS.artifactGraph, enValues);
    collect(zhCN.artifactGraph, zhValues);

    expect(enValues.length).toBeGreaterThan(20);
    expect(zhValues.length).toBeGreaterThan(20);
    for (const s of enValues) {
      expect(/[\u4e00-\u9fff]/.test(s), `Chinese leaked in en-US: ${s}`).toBe(false);
    }

    const forbiddenJargon = /\b(SQLite|OffscreenCanvas|canvas-worker|html-sandbox|0 FPS|GraphOp)\b/i;
    for (const s of [...enValues, ...zhValues]) {
      expect(forbiddenJargon.test(s), `Internal jargon leaked in UI copy: ${s}`).toBe(false);
    }
  });
});
