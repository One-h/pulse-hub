import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@shared/i18n';
import type { RichFlowBlock } from '@contracts';
import { SchemaCard } from '@features/widgets';
import {
  coerceRichBlocks,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
} from '@features/widgets/renderers/schemaBlocks';
import {
  buildFlowRoughScene,
  computeFlowLayout,
} from '@features/widgets/renderers/schema-blocks/flowLayout';
import { resolveGraphVideoPalette } from '@features/artifacts/video-export/model/graphVideoExport';
import { drawFlowBlockForVideo } from '@features/artifacts/video-export/model/richVideo/flowRenderer';
import { layoutRichDocument } from '@features/artifacts/video-export/model/richVideo/planner';
import {
  planRichVideoKeyframes,
  synthesizeFlowVideoSnapshots,
} from '@features/artifacts/video-export/model/richVideoExport';

describe('L1: Issue #417 Drawcast Automatic Topology Flow & Diagram Alias', () => {
  it('normalizes diagram alias, direction aliases, shapes, 10-color tokens, states, sub/sublabel, and groups', () => {
    const raw = {
      type: 'diagram',
      id: 'flow-diag-1',
      direction: 'down',
      label: 'Triage Flow',
      groups: [
        { id: 'ingress', label: 'Ingress Layer', color: 'sky' },
      ],
      nodes: [
        {
          id: 'start',
          label: 'Request',
          sub: 'HTTP /v2',
          shape: 'ellipse',
          color: 'teal',
          state: 'done',
          group: 'ingress',
        },
        {
          id: 'check',
          label: 'Cache Hit?',
          sublabel: 'Redis L1',
          sub: 'ignored',
          shape: 'diamond',
          state: 'doing',
          group: 'ingress',
        },
        {
          id: 'fail',
          label: 'Timeout',
          state: 'failed',
        },
      ],
      edges: [
        { from: 'start', to: 'check', color: 'green' },
        { from: 'check', to: 'fail', label: 'Miss', dashed: true },
        { from: 'missing', to: 'start' },
      ],
    };

    const [coerced] = coerceRichBlocks([raw]);
    expect(coerced?.type).toBe('flow');
    const norm = computeFlowLayout(coerced as RichFlowBlock);
    expect(norm.direction).toBe('TB');
    expect(norm.groups).toHaveLength(1);
    expect(norm.groups[0].color).toBe('blue');
    expect(norm.nodes[0]).toMatchObject({
      id: 'start',
      sublabel: 'HTTP /v2',
      shape: 'ellipse',
      color: 'teal',
      state: 'done',
      group: 'ingress',
    });
    expect(norm.nodes[1]).toMatchObject({
      id: 'check',
      sublabel: 'Redis L1',
      shape: 'diamond',
      color: 'blue',
      state: 'doing',
    });
    expect(norm.nodes[2]).toMatchObject({
      id: 'fail',
      shape: 'rect',
      color: 'red',
      state: 'failed',
    });
    expect(norm.edges).toHaveLength(2);

    // Schema helpers auto-activate whiteboard surface for both `flow` and `diagram`
    expect(resolveRichSurfaceMode({ blocks: [raw] })).toBe('whiteboard');
    expect(resolveRichInkStyle({ blocks: [{ ...raw, style: 'hand' }] })).toBe('hand');
  });

  it('computes ellipse/diamond perimeter ports, group bounding boxes, and cached rough.js paths', () => {
    const flow: { type: 'flow' } & RichFlowBlock = {
      type: 'flow',
      id: 'topo-417',
      label: 'Pipeline',
      direction: 'LR',
      groups: [
        { id: 'left-zone', label: 'Collect', color: 'blue' },
        { id: 'right-zone', label: 'Ship', color: 'green' },
      ],
      nodes: [
        { id: 'a', label: 'Ingest', shape: 'ellipse', group: 'left-zone', state: 'done' },
        { id: 'b', label: 'Gate', shape: 'diamond', group: 'left-zone', state: 'doing' },
        { id: 'c', label: 'Release', shape: 'rect', group: 'right-zone', state: 'todo' },
      ],
      edges: [
        { from: 'a', to: 'b', label: 'ok' },
        { from: 'b', to: 'c', label: 'pass' },
        { from: 'c', to: 'a', label: 'retry', dashed: true },
      ],
    };

    const layout = computeFlowLayout(flow);
    expect(layout.groups).toHaveLength(2);
    const [gLeft, gRight] = layout.groups;
    const nodeA = layout.nodes.find((n) => n.id === 'a')!;
    const nodeB = layout.nodes.find((n) => n.id === 'b')!;
    const nodeC = layout.nodes.find((n) => n.id === 'c')!;

    // Groups strictly enclose member nodes and stay horizontally separated
    expect(gLeft.x).toBeLessThan(nodeA.x);
    expect(gLeft.x + gLeft.width).toBeGreaterThan(nodeB.x + nodeB.width);
    expect(gRight.x).toBeGreaterThanOrEqual(gLeft.x + gLeft.width - 1);

    // Ellipse/diamond boxes do not overlap; back-edge routes safely below group bottom
    expect(nodeB.x).toBeGreaterThanOrEqual(nodeA.x + nodeA.width + 20);
    const backEdge = layout.edges.find((e) => e.kind === 'back')!;
    expect(Math.max(...backEdge.points.map((p) => p.y))).toBeGreaterThan(nodeC.y + nodeC.height);

    // Deterministic clean vs hand rough.js scenes with identical seeds
    const cleanScene = buildFlowRoughScene(layout, 'clean');
    const handScene1 = buildFlowRoughScene(layout, 'hand');
    const handScene2 = buildFlowRoughScene(layout, 'hand');
    expect(cleanScene.nodes.every((n) => n.strokePaths.length > 0 && n.fillPaths.length > 0)).toBe(true);
    expect(handScene1.nodes[0].strokePaths).toEqual(handScene2.nodes[0].strokePaths);
    expect(handScene1.edges[0].strokePaths[0]).not.toEqual(layout.edges[0].path);
  });

  it('renders whiteboard flow card & supports video snapshot planning and 2D frame rendering without error', () => {
    const diagramBlock = {
      type: 'diagram',
      id: 'flow-main',
      style: 'hand',
      direction: 'LR',
      groups: [{ id: 'g1', label: 'Stage 1', color: 'violet' }],
      nodes: [
        { id: 'n1', label: 'Parse', shape: 'ellipse', state: 'done', group: 'g1' },
        { id: 'n2', label: 'Route?', shape: 'diamond', state: 'doing', group: 'g1' },
        { id: 'n3', label: 'Emit', shape: 'rect', state: 'todo' },
      ],
      edges: [
        { from: 'n1', to: 'n2' },
        { from: 'n2', to: 'n3', label: 'yes' },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: '拓扑白板',
          state: { blocks: [diagramBlock] },
        }),
      ),
    );
    expect(html).toContain('data-rich-surface="whiteboard"');
    expect(html).toContain('data-rich-ink-style="hand"');
    expect(html).toContain('data-testid="schema-flow-group"');
    expect(html).toContain('data-shape="ellipse"');
    expect(html).toContain('data-shape="diamond"');
    expect(html).toContain('flow-export-svg-btn');
    expect(html).toContain('flow-export-png-btn');

    const [coercedDiagram] = coerceRichBlocks([diagramBlock]);
    const snaps = synthesizeFlowVideoSnapshots(coercedDiagram as RichFlowBlock);
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    const plan = planRichVideoKeyframes(snaps, { artifactId: 'flow-video-417', title: 'Flow Video' });
    expect(plan.keyframes.length).toBe(snaps.length);

    const docLayout = layoutRichDocument({ blocks: [diagramBlock as never] }, 620);
    expect(docLayout.blocks[0].h).toBeGreaterThan(80);
    expect(Object.keys(docLayout.shapeBoundsById)).toEqual(['n1', 'n2', 'n3']);

    // Exercise 2D canvas flow video renderer via minimal no-op mock context
    const ops: string[] = [];
    const ctx = {
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arcTo: () => {},
      arc: () => {},
      rect: () => {},
      clip: () => {},
      fill: () => ops.push('fill'),
      stroke: () => ops.push('stroke'),
      setLineDash: () => {},
      translate: () => {},
      scale: () => {},
      fillText: () => {},
      measureText: () => ({ width: 32 }),
    } as unknown as CanvasRenderingContext2D;

    drawFlowBlockForVideo(ctx, coercedDiagram as RichFlowBlock, {
      x: 16,
      y: 16,
      w: 580,
      h: docLayout.blocks[0].h,
      palette: resolveGraphVideoPalette(),
      addedShapeIds: new Set(['n2', 'n3']),
      transitionProgress: 0.75,
      styleOverride: 'hand',
    });
    expect(ops).toContain('stroke');
    expect(ops).toContain('fill');
  });
});
