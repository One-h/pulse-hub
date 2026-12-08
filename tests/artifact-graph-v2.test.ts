import { describe, expect, it } from 'vitest';
import {
  clampGraphZoom,
  computeGraphCausalChain,
  computeGraphFitTransform,
  computeGraphLayout,
  estimateEdgeLabelPillWidth,
  formatCompactFileRef,
  GRAPH_MAX_ZOOM,
  GRAPH_MIN_ZOOM,
  projectGraphAtStep,
  resolveGraphLayoutDirection,
} from '../src/canvas-runtime/artifactGraph';
import type {
  GraphBranchMeta,
  GraphEdge,
  GraphNode,
  GraphOpRecord,
  GraphProjection,
} from '../src/generated/protocol';
import { enUS } from '../src/i18n/en-US';
import { zhCN } from '../src/i18n/zh-CN';

function makeMultiGroupProjection(extraStage = false): GraphProjection {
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
      op: { op: 'upsert_group', id: 'g-scope', title: 'Scoping', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 2000,
      op: { op: 'upsert_group', id: 'g-design', title: 'Design', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 3000,
      op: { op: 'upsert_group', id: 'g-verify', title: 'Verification', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 4000,
      op: {
        op: 'add_node',
        id: 'n-req',
        title: 'Audit Card Layout',
        summary: 'Identify horizontal clipping in 560x420 cards',
        status: 'verified',
        groupId: 'g-scope',
        fileRef: 'src/components/ArtifactGraphCard.tsx:170',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 5000,
      op: {
        op: 'add_node',
        id: 'n-layout',
        title: 'LR/TB Layout Engine',
        summary: 'Add smooth cubic Bézier routing and direction toggle',
        status: 'verified',
        groupId: 'g-design',
        fileRef: 'src/canvas-runtime/artifactGraph.ts:520',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 6000,
      op: {
        op: 'add_node',
        id: 'n-chrome',
        title: 'Minimal Chrome & Replay Strip',
        summary: 'Hide redundant branch bar and collapse replay controls',
        status: 'active',
        groupId: 'g-design',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 7000,
      op: {
        op: 'add_node',
        id: 'n-e2e',
        title: 'Headless Chrome Smoke',
        summary: 'Verify auto-fit, drag-pan isolation, and causal highlight',
        status: 'decided',
        groupId: 'g-verify',
        fileRef: 'tests/browser/artifact-graph-v2.test.ts:1',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 8000,
      op: {
        op: 'add_edge',
        from: 'n-req',
        to: 'n-layout',
        kind: 'leads_to',
        label: 'design',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 9000,
      op: {
        op: 'add_edge',
        from: 'n-req',
        to: 'n-chrome',
        kind: 'spawns',
        label: 'simplify',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 10000,
      op: {
        op: 'add_edge',
        from: 'n-layout',
        to: 'n-e2e',
        kind: 'supports',
        label: 'verify',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 11000,
      op: {
        op: 'add_edge',
        from: 'n-chrome',
        to: 'n-e2e',
        kind: 'supports',
        label: 'validate',
      },
    },
  ];

  if (extraStage) {
    ops.push(
      {
        seq: 12,
        branchId: 'main',
        ts: 12000,
        op: { op: 'upsert_group', id: 'g-ship', title: 'Delivery', tone: 'warning' },
      },
      {
        seq: 13,
        branchId: 'main',
        ts: 13000,
        op: {
          op: 'add_node',
          id: 'n-pr',
          title: 'Open PR with Visual Evidence',
          status: 'active',
          groupId: 'g-ship',
        },
      },
      {
        seq: 14,
        branchId: 'main',
        ts: 14000,
        op: {
          op: 'add_edge',
          from: 'n-e2e',
          to: 'n-pr',
          kind: 'evolves_to',
          label: 'deliver',
        },
      },
    );
  }

  return projectGraphAtStep(
    {
      artifactId: 'living-graph-v2-test',
      branches: [mainBranch],
      opsByBranch: { main: ops },
    },
    'main',
  );
}

function assertNoNodeOverlaps(
  nodes: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      const overlaps =
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      expect(overlaps, `Nodes ${i} and ${j} overlapped`).toBe(false);
    }
  }
}

describe('Living Graph 2.0: LR/TB layout, smooth Bézier routing, causal chains & Auto-Fit', () => {
  it('computes non-overlapping LR and TB layouts with smooth cubic Bézier edges', () => {
    const proj = makeMultiGroupProjection(false);

    const lr = computeGraphLayout(proj, { direction: 'LR', compact: true });
    expect(lr.direction).toBe('LR');
    expect(lr.groups).toHaveLength(3);
    expect(lr.nodes).toHaveLength(4);
    assertNoNodeOverlaps(lr.nodes);
    // In LR mode groups progress strictly left-to-right
    expect(lr.groups[1].x).toBeGreaterThan(lr.groups[0].x + lr.groups[0].w);
    expect(lr.groups[2].x).toBeGreaterThan(lr.groups[1].x + lr.groups[1].w);
    // Nodes with fileRef receive taller height than nodes without fileRef
    const withRef = lr.nodes.find((n) => n.node.id === 'n-req')!;
    const withoutRef = lr.nodes.find((n) => n.node.id === 'n-chrome')!;
    expect(withRef.h).toBeGreaterThan(withoutRef.h);
    // Forward edges use smooth cubic Bézier curves
    expect(lr.edges.every((e) => e.path.startsWith('M ') && e.path.includes(' C '))).toBe(true);

    const tb = computeGraphLayout(proj, { direction: 'TB', compact: true });
    expect(tb.direction).toBe('TB');
    expect(tb.groups).toHaveLength(3);
    expect(tb.nodes).toHaveLength(4);
    assertNoNodeOverlaps(tb.nodes);
    // In TB mode groups stack strictly top-to-bottom with unified width
    expect(tb.groups[1].y).toBeGreaterThan(tb.groups[0].y + tb.groups[0].h);
    expect(tb.groups[2].y).toBeGreaterThan(tb.groups[1].y + tb.groups[1].h);
    expect(tb.groups[0].w).toBe(tb.groups[1].w);
    expect(tb.groups[1].w).toBe(tb.groups[2].w);
    expect(tb.edges.every((e) => e.path.startsWith('M ') && e.path.includes(' C '))).toBe(true);
  });

  it('supports ungrouped DAGs in both LR and TB directions without overlap', () => {
    const baseBranch: GraphBranchMeta = { branchId: 'main', title: 'main', createdAt: 1 };
    const ops: GraphOpRecord[] = [
      { seq: 1, branchId: 'main', ts: 1, op: { op: 'add_node', id: 'a', title: 'A', status: 'verified' } },
      { seq: 2, branchId: 'main', ts: 2, op: { op: 'add_node', id: 'b', title: 'B', status: 'active' } },
      { seq: 3, branchId: 'main', ts: 3, op: { op: 'add_node', id: 'c', title: 'C', status: 'exploring' } },
      { seq: 4, branchId: 'main', ts: 4, op: { op: 'add_node', id: 'd', title: 'D', status: 'decided' } },
      { seq: 5, branchId: 'main', ts: 5, op: { op: 'add_edge', from: 'a', to: 'b', kind: 'leads_to' } },
      { seq: 6, branchId: 'main', ts: 6, op: { op: 'add_edge', from: 'a', to: 'c', kind: 'spawns' } },
      { seq: 7, branchId: 'main', ts: 7, op: { op: 'add_edge', from: 'b', to: 'd', kind: 'supports' } },
      { seq: 8, branchId: 'main', ts: 8, op: { op: 'add_edge', from: 'c', to: 'd', kind: 'supports' } },
      // Add a back-edge to exercise rounded orthogonal detour
      { seq: 9, branchId: 'main', ts: 9, op: { op: 'add_edge', from: 'd', to: 'a', kind: 'refutes', label: 'retry' } },
    ];
    const proj = projectGraphAtStep(
      { artifactId: 'dag', branches: [baseBranch], opsByBranch: { main: ops } },
      'main',
    );

    const lr = computeGraphLayout(proj, { direction: 'LR' });
    const tb = computeGraphLayout(proj, { direction: 'TB' });
    assertNoNodeOverlaps(lr.nodes);
    assertNoNodeOverlaps(tb.nodes);
    const backEdgeLr = lr.edges.find((e) => e.edge.from === 'd' && e.edge.to === 'a')!;
    const backEdgeTb = tb.edges.find((e) => e.edge.from === 'd' && e.edge.to === 'a')!;
    expect(backEdgeLr.path).toContain('Q ');
    expect(backEdgeTb.path).toContain('Q ');
  });

  it('auto-selects TB for tall narrow containers and honors explicit overrides', () => {
    const proj = makeMultiGroupProjection(true);

    // Wide card viewport prefers LR
    expect(
      resolveGraphLayoutDirection(proj, {
        compact: true,
        containerWidth: 920,
        containerHeight: 360,
        preference: 'auto',
      }),
    ).toBe('LR');

    // Tall narrow viewport automatically prefers TB for better readability
    expect(
      resolveGraphLayoutDirection(proj, {
        compact: true,
        containerWidth: 340,
        containerHeight: 620,
        preference: 'auto',
      }),
    ).toBe('TB');

    // Explicit preference always overrides auto heuristic
    expect(
      resolveGraphLayoutDirection(proj, {
        compact: true,
        containerWidth: 920,
        containerHeight: 360,
        preference: 'TB',
      }),
    ).toBe('TB');
    expect(
      resolveGraphLayoutDirection(proj, {
        compact: true,
        containerWidth: 340,
        containerHeight: 620,
        preference: 'LR',
      }),
    ).toBe('LR');
  });

  it('computes accurate upstream & downstream causal chains for diamonds, siblings, and cycles', () => {
    const makeNode = (id: string): GraphNode => ({
      id,
      title: id,
      summary: null,
      status: 'active',
      groupId: null,
      evidence: null,
      fileRef: null,
      url: null,
      sessionId: null,
      tags: [],
      createdSeq: 1,
      updatedSeq: 1,
      history: [],
    });
    const nodes = ['root', 'left', 'right', 'merge', 'leaf', 'unrelated'].map(makeNode);
    const edges: GraphEdge[] = [
      { id: 'e1', from: 'root', to: 'left', kind: 'leads_to', label: null, createdSeq: 1 },
      { id: 'e2', from: 'root', to: 'right', kind: 'leads_to', label: null, createdSeq: 2 },
      { id: 'e3', from: 'left', to: 'merge', kind: 'supports', label: null, createdSeq: 3 },
      { id: 'e4', from: 'right', to: 'merge', kind: 'supports', label: null, createdSeq: 4 },
      { id: 'e5', from: 'merge', to: 'leaf', kind: 'evolves_to', label: null, createdSeq: 5 },
      { id: 'e6', from: 'root', to: 'unrelated', kind: 'spawns', label: null, createdSeq: 6 },
    ];

    // Focus on `left`: upstream = {root}, downstream = {merge, leaf}; `right` & `unrelated` excluded
    const fromLeft = computeGraphCausalChain(nodes, edges, 'left')!;
    expect([...fromLeft.upstreamNodeIds]).toEqual(['root']);
    expect([...fromLeft.downstreamNodeIds].sort()).toEqual(['leaf', 'merge']);
    expect(fromLeft.highlightedNodeIds.has('right')).toBe(false);
    expect(fromLeft.highlightedNodeIds.has('unrelated')).toBe(false);
    expect([...fromLeft.highlightedEdgeIds].sort()).toEqual(['e1', 'e3', 'e5']);

    // Focus on diamond merge: BOTH upstream paths highlighted
    const fromMerge = computeGraphCausalChain(nodes, edges, 'merge')!;
    expect([...fromMerge.upstreamNodeIds].sort()).toEqual(['left', 'right', 'root']);
    expect([...fromMerge.downstreamNodeIds]).toEqual(['leaf']);
    expect([...fromMerge.highlightedEdgeIds].sort()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);

    // Cycle safety: adding leaf -> root must terminate cleanly
    const cyclicEdges: GraphEdge[] = [
      ...edges,
      { id: 'e-cycle', from: 'leaf', to: 'root', kind: 'refutes', label: null, createdSeq: 7 },
    ];
    const cyclicChain = computeGraphCausalChain(nodes, cyclicEdges, 'left')!;
    expect(cyclicChain.highlightedNodeIds.has('root')).toBe(true);
    expect(cyclicChain.highlightedNodeIds.has('leaf')).toBe(true);

    // Missing or null node returns null
    expect(computeGraphCausalChain(nodes, edges, null)).toBeNull();
    expect(computeGraphCausalChain(nodes, edges, 'does-not-exist')).toBeNull();
  });

  it('computes Auto-Fit transform with centering, lower bound protection, and incremental expansion', () => {
    // Small graph fits at 100% and centers cleanly
    const smallFit = computeGraphFitTransform(600, 400, 300, 200, { padding: 16 });
    expect(smallFit.scale).toBe(1);
    expect(smallFit.x).toBe(150);
    expect(smallFit.y).toBe(100);

    // Multi-group graph scales down smoothly to keep entire scene visible
    const baseProj = makeMultiGroupProjection(false);
    const expandedProj = makeMultiGroupProjection(true);
    const baseLayout = computeGraphLayout(baseProj, { direction: 'LR', compact: true });
    const expandedLayout = computeGraphLayout(expandedProj, { direction: 'LR', compact: true });

    const fitBefore = computeGraphFitTransform(560, 340, baseLayout.width, baseLayout.height, {
      padding: 14,
    });
    const fitAfter = computeGraphFitTransform(
      560,
      340,
      expandedLayout.width,
      expandedLayout.height,
      { padding: 14 },
    );

    expect(fitBefore.scale).toBeLessThan(1);
    expect(fitBefore.scale).toBeGreaterThanOrEqual(GRAPH_MIN_ZOOM);
    expect(fitAfter.scale).toBeLessThan(fitBefore.scale);
    expect(expandedLayout.width * fitAfter.scale).toBeLessThanOrEqual(560);

    // Extremely huge graph respects GRAPH_MIN_ZOOM lower bound and aligns left padding
    const hugeFit = computeGraphFitTransform(500, 300, 4000, 2000, { padding: 14 });
    expect(hugeFit.scale).toBe(GRAPH_MIN_ZOOM);
    expect(hugeFit.x).toBe(14);
    expect(hugeFit.y).toBe(14);

    // Manual zoom clamp bounds
    expect(clampGraphZoom(0.05)).toBe(GRAPH_MIN_ZOOM);
    expect(clampGraphZoom(9)).toBe(GRAPH_MAX_ZOOM);
  });

  it('formats compact fileRef chips, estimates capsule widths, and keeps new i18n copy jargon-free', () => {
    expect(formatCompactFileRef('src/components/ArtifactGraphCard.tsx:142')).toBe(
      'ArtifactGraphCard.tsx:142',
    );
    expect(formatCompactFileRef('services/db.ts:56')).toBe('services/db.ts:56');
    expect(formatCompactFileRef('README.md')).toBe('README.md');

    expect(estimateEdgeLabelPillWidth('推进')).toBeGreaterThanOrEqual(36);
    expect(estimateEdgeLabelPillWidth('investigate root cause')).toBeGreaterThan(
      estimateEdgeLabelPillWidth('ok'),
    );

    // Verify newly added bilingual keys are concise & jargon-free
    expect(zhCN.artifactGraph.minimalSummaryBadge(6, 11)).toBe('6 节点 · 11 步');
    expect(enUS.artifactGraph.minimalSummaryBadge(6, 11)).toBe('6 nodes · 11 steps');
    expect(zhCN.artifactGraph.replayExpandBtn).toBe('回放');
    expect(enUS.artifactGraph.replayExpandBtn).toBe('Replay');
  });
});
