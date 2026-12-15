import { describe, expect, it, vi } from 'vitest';
import {
  buildPreviewTruncatedForkContext,
  computeGraphLayout,
  estimateGraphNodeSize,
  projectGraphAtStep,
  type GraphNodeLayout,
  type GraphSceneLayout,
} from '@features/artifacts/graph/model/artifactGraph';
import { planGraphVideoKeyframes } from '@features/artifacts/video-export/model/graphVideo/planner';
import { renderGraphVideoFrame } from '@features/artifacts/video-export/model/graphVideo/renderer';
import type { GraphVideoThemePalette } from '@features/artifacts/video-export/model/graphVideo/types';
import type { SchemaBlock } from '../src/features/widgets/renderers/schemaBlocks';
import type { GraphArtifactSnapshot, GraphNode, GraphOpRecord, RichBlock } from '@contracts';

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=';

function assertZeroNodeOverlaps(layout: GraphSceneLayout): void {
  const nodes = layout.nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
      const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
      expect(
        overlapX && overlapY,
        `Nodes ${a.node.id} (${a.x},${a.y},${a.w}x${a.h}) and ${b.node.id} (${b.x},${b.y},${b.w}x${b.h}) overlap in ${layout.direction}`,
      ).toBe(false);
    }
  }
}

function assertNodesEnclosedByGroups(layout: GraphSceneLayout): void {
  const groupById = new Map(layout.groups.map((g) => [g.id, g]));
  for (const nl of layout.nodes) {
    const gid = nl.node.groupId ?? '__ungrouped__';
    const grp = groupById.get(gid);
    if (!grp) continue;
    expect(nl.x).toBeGreaterThanOrEqual(grp.x);
    expect(nl.y).toBeGreaterThanOrEqual(grp.y);
    expect(nl.x + nl.w).toBeLessThanOrEqual(grp.x + grp.w);
    expect(nl.y + nl.h).toBeLessThanOrEqual(grp.y + grp.h);
  }
}

function buildMixedRichGraphSnapshot(): GraphArtifactSnapshot {
  const rateTableBlock: SchemaBlock = {
    id: 'tbl-commission',
    type: 'table',
    label: 'Commission Matrix',
    columns: [
      { key: 'case', label: 'Case' },
      { key: 'creator', label: 'Creator', align: 'right' },
      { key: 'platform', label: 'Platform', align: 'right' },
      { key: 'status', label: 'Rule', align: 'center' },
    ],
    rows: [
      { case: 'Standard', creator: '80%', platform: '20%', status: { text: 'Active', tone: 'success', badge: true } },
      { case: 'VIP Tier', creator: '85%', platform: '15%', status: { text: 'Active', tone: 'accent', badge: true } },
      { case: 'Enterprise', creator: '90%', platform: '10%', status: { text: 'Custom', tone: 'warning', badge: true } },
      { case: 'Promo Launch', creator: '92%', platform: '8%', status: { text: 'Cap 30d', tone: 'muted', badge: true } },
    ],
  };

  const chartAndKpiBlocks: SchemaBlock[] = [
    {
      type: 'row',
      children: [
        { type: 'kpi', label: 'Monthly GMV', value: '$128K', delta: '+18%', tone: 'success' },
        { type: 'kpi', label: 'Avg Take Rate', value: '15.4%', delta: '-1.2%', tone: 'accent' },
      ],
    },
    {
      type: 'bar_chart',
      label: 'Channel Share',
      unit: '%',
      items: [
        { label: 'Direct', value: 54, tone: 'accent' },
        { label: 'Affiliate', value: 31, tone: 'success' },
        { label: 'Partner', value: 15, tone: 'warning' },
      ],
    },
  ];

  const ops: GraphOpRecord[] = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      op: { op: 'upsert_group', id: 'g-input', title: 'Input & Plain', tone: 'accent' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      op: { op: 'upsert_group', id: 'g-matrix', title: 'Rate Matrix & Charts', tone: 'warning' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      op: { op: 'upsert_group', id: 'g-decision', title: 'Decision & Verification', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      op: {
        op: 'add_node',
        id: 'n-plain-root',
        title: 'Order Event Intake',
        summary: 'Standard checkout webhook received',
        status: 'verified',
        groupId: 'g-input',
        fileRef: 'services/tap/intake.ts:24',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      op: {
        op: 'add_node',
        id: 'n-table',
        title: 'Multi-Case Rate Table',
        summary: 'Applies tier rules by merchant cohort',
        status: 'active',
        groupId: 'g-matrix',
        blocks: [rateTableBlock as unknown as RichBlock],
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      op: {
        op: 'add_node',
        id: 'n-chart',
        title: 'Revenue & Share Breakdown',
        summary: 'Projected GMV and channel distribution',
        status: 'verified',
        groupId: 'g-matrix',
        blocks: chartAndKpiBlocks as unknown as RichBlock[],
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      op: {
        op: 'add_node',
        id: 'n-decide',
        title: 'Final Payout Policy',
        summary: 'Approved with automated verification checks',
        status: 'decided',
        groupId: 'g-decision',
        blocks: [
          {
            type: 'callout',
            title: 'Auto-hold threshold enabled',
            detail: 'Orders above $5,000 require risk sign-off.',
            tone: 'warning',
            badge: 'RULE',
          },
          {
            type: 'progress',
            label: 'Migration rollout',
            value: 82,
            max: 100,
            tone: 'success',
          },
          {
            type: 'checklist',
            label: 'Go-live checks',
            items: [
              { label: 'Unit & settlement tests', checked: true },
              { label: 'Finance sign-off', checked: true },
              { label: 'Shadow traffic replay', checked: false },
            ],
          },
          {
            type: 'image',
            src: SAMPLE_PNG,
            alt: 'Settlement badge',
            caption: 'Verified snapshot',
          },
        ],
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      op: { op: 'add_edge', from: 'n-plain-root', to: 'n-table', kind: 'leads_to', label: 'route' },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      op: { op: 'add_edge', from: 'n-plain-root', to: 'n-chart', kind: 'supports', label: 'metrics' },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      op: { op: 'add_edge', from: 'n-table', to: 'n-decide', kind: 'leads_to', label: 'apply' },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      op: { op: 'add_edge', from: 'n-chart', to: 'n-decide', kind: 'supports', label: 'confirm' },
    },
  ];

  const branches = [{ branchId: 'main', title: 'main', createdAt: 1700000000000 }];
  const projection = projectGraphAtStep(
    { artifactId: 'tap-rich-test', branches, opsByBranch: { main: ops } },
    'main',
  );
  return {
    artifactId: 'tap-rich-test',
    activeBranchId: 'main',
    branches,
    opsByBranch: { main: ops },
    projection,
  };
}

function createMockCanvasContext() {
  const fillTextCalls: string[] = [];
  const noop = vi.fn();
  const ctx = {
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    setLineDash: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (text: string) => ({ width: text.length * 6.5 }),
    fillText: vi.fn((text: string) => {
      fillTextCalls.push(String(text));
    }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'top',
  } as unknown as CanvasRenderingContext2D;
  return { ctx, fillTextCalls };
}

const TEST_PALETTE: GraphVideoThemePalette = {
  mode: 'dark',
  canvasBg: '#0b0e14',
  surface: '#111622',
  surfaceElevated: '#171d2c',
  border: '#273147',
  borderStrong: '#3b4a69',
  textPrimary: '#f1f5f9',
  textSecondary: '#cbd5e1',
  textMuted: '#94a3b8',
  accent: '#38bdf8',
  accentSoft: 'rgba(56, 189, 248, 0.16)',
  success: '#22c55e',
  warning: '#f59e0b',
  danger: '#ef4444',
  exploring: '#38bdf8',
  evolves: '#a78bfa',
  decidedAmber: '#f59e0b',
  fontSans: 'system-ui, sans-serif',
  fontMono: 'monospace',
};

describe('L1: Living Graph Rich Nodes — Dynamic Sizing, Zero-Overlap Layout, Replay & Video Export', () => {
  it('preserves exact legacy dimensions for plain nodes and expands rich nodes within bounds', () => {
    const plainNode: GraphNode = {
      id: 'n-plain',
      title: 'Plain Node',
      status: 'exploring',
      tags: [],
      createdSeq: 1,
      updatedSeq: 1,
      history: [],
    };
    const plainWithRef: GraphNode = { ...plainNode, id: 'n-plain-ref', fileRef: 'src/app.ts:10' };

    expect(estimateGraphNodeSize(plainNode, true)).toEqual({ w: 196, h: 86 });
    expect(estimateGraphNodeSize(plainNode, false)).toEqual({ w: 224, h: 96 });
    expect(estimateGraphNodeSize(plainWithRef, true)).toEqual({ w: 196, h: 108 });
    expect(estimateGraphNodeSize(plainWithRef, false)).toEqual({ w: 224, h: 120 });

    const wideTableNode: GraphNode = {
      ...plainNode,
      id: 'n-wide-table',
      blocks: [
        {
          type: 'table',
          columns: [
            { key: 'a', label: 'Tier Name' },
            { key: 'b', label: 'Creator %' },
            { key: 'c', label: 'Platform %' },
            { key: 'd', label: 'Settlement' },
          ],
          rows: [
            { a: 'Standard', b: '80%', c: '20%', d: 'T+3' },
            { a: 'VIP', b: '85%', c: '15%', d: 'T+1' },
          ],
        },
      ],
    };

    const richCompact = estimateGraphNodeSize(wideTableNode, true);
    const richFocus = estimateGraphNodeSize(wideTableNode, false);
    expect(richCompact.w).toBeGreaterThan(196);
    expect(richCompact.w).toBeLessThanOrEqual(420);
    expect(richCompact.h).toBeGreaterThan(130);
    expect(richFocus.w).toBeGreaterThan(richCompact.w);
    expect(richFocus.w).toBeLessThanOrEqual(480);
  });

  it('produces zero node overlaps and encloses all rich + plain nodes inside group zones in both LR and TB', () => {
    const snapshot = buildMixedRichGraphSnapshot();

    for (const direction of ['LR', 'TB'] as const) {
      for (const compact of [true, false]) {
        const groupedLayout = computeGraphLayout(snapshot.projection, { direction, compact });
        expect(groupedLayout.nodes.length).toBe(4);
        expect(groupedLayout.groups.length).toBe(3);
        assertZeroNodeOverlaps(groupedLayout);
        assertNodesEnclosedByGroups(groupedLayout);

        const plainBox = groupedLayout.nodes.find((n) => n.node.id === 'n-plain-root') as GraphNodeLayout;
        const tableBox = groupedLayout.nodes.find((n) => n.node.id === 'n-table') as GraphNodeLayout;
        expect(tableBox.w).toBeGreaterThan(plainBox.w);
        expect(tableBox.h).toBeGreaterThan(plainBox.h);

        // Also verify ungrouped DAG layout in both LR and TB
        const ungroupedProj = { ...snapshot.projection, groups: [] };
        const ungroupedLayout = computeGraphLayout(ungroupedProj, { direction, compact });
        expect(ungroupedLayout.nodes.length).toBe(4);
        assertZeroNodeOverlaps(ungroupedLayout);
      }
    }
  });

  it('tracks blocks accurately through stepSeq time-travel replay and fork context snapshots', () => {
    const ops: GraphOpRecord[] = [
      {
        seq: 1,
        branchId: 'main',
        ts: 1000,
        op: {
          op: 'add_node',
          id: 'n1',
          title: 'Initial Rates',
          status: 'exploring',
          blocks: [{ type: 'kpi', label: 'Rate', value: '20%' }],
        },
      },
      {
        seq: 2,
        branchId: 'main',
        ts: 2000,
        op: {
          op: 'update_node',
          id: 'n1',
          status: 'verified',
          blocks: [
            { type: 'kpi', label: 'Rate', value: '15%' },
            { type: 'callout', title: 'Updated after review', tone: 'success' },
          ],
        },
      },
    ];
    const snap = {
      artifactId: 'replay-rich',
      branches: [{ branchId: 'main', title: 'main', createdAt: 900 }],
      opsByBranch: { main: ops },
    };

    const at1 = projectGraphAtStep(snap, 'main', 1);
    expect(at1.nodes?.[0].blocks).toHaveLength(1);
    expect((at1.nodes?.[0].blocks?.[0] as { value?: string })?.value).toBe('20%');

    const at2 = projectGraphAtStep(snap, 'main', 2);
    expect(at2.nodes?.[0].blocks).toHaveLength(2);
    expect((at2.nodes?.[0].blocks?.[0] as { value?: string })?.value).toBe('15%');

    const forkCtx = buildPreviewTruncatedForkContext(
      at1,
      {
        branchId: 'fork-1',
        title: 'Alt Rate',
        forkedFromBranch: 'main',
        forkedFromSeq: 1,
        createdAt: 3000,
      },
      'n1',
      'Try 12% cap',
    );
    expect(forkCtx).toContain('blocks: 1 (kpi)');
    expect(forkCtx).not.toContain('callout');
  });

  it('renders rich node blocks cleanly in offline graphVideo renderer without errors', () => {
    const snapshot = buildMixedRichGraphSnapshot();
    const plan = planGraphVideoKeyframes(snapshot, {
      branchId: 'main',
      title: 'TAP Commission Split Graph',
      direction: 'LR',
    });

    expect(plan.keyframes.length).toBeGreaterThan(0);
    const finalFrame = plan.keyframes[plan.keyframes.length - 1];
    const { ctx, fillTextCalls } = createMockCanvasContext();

    expect(() =>
      renderGraphVideoFrame(ctx, plan, finalFrame, TEST_PALETTE, {
        transitionProgress: 1,
        holdProgress: 0,
        locale: 'en-US',
      }),
    ).not.toThrow();

    const renderedText = fillTextCalls.join(' | ');
    expect(renderedText).toContain('Standard');
    expect(renderedText).toContain('80%');
    expect(renderedText).toContain('$128K');
    expect(renderedText).toContain('Direct');
    expect(renderedText).toContain('Auto-hold threshold enabled');
    expect(renderedText).toContain('82%');
    expect(renderedText).toContain('Unit & settlement tests');
  });
});
