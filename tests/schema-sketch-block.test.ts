import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { estimateGraphNodeSize } from '@features/artifacts/graph/model/artifactGraph';
import { drawRichNodeBlocksPreview } from '@features/artifacts/video-export/model/graphVideo/richNodeRenderer';
import type { GraphVideoThemePalette } from '@features/artifacts/video-export/model/graphVideo/types';
import type { RichSketchBlock } from '@contracts';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import {
  buildSketchRenderScene,
  coerceRichBlocks,
  hashSketchSeed,
  layoutSketchBlock,
  MAX_SKETCH_COORD,
  MAX_SKETCH_DIM,
  MAX_SKETCH_SHAPES,
  SKETCH_COLORS,
  wrapSketchText,
} from '../src/features/widgets/renderers/schemaBlocks';
import {
  resolveConnectorPoints,
  resolveShapeBox,
  type ShapeBox,
} from '../src/features/widgets/renderers/schema-blocks/sketchLayout';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';

function renderLocalizedCard(
  state: Record<string, unknown>,
  locale: ResolvedLocale = 'zh-CN',
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(SchemaCard, {
        title: 'Sketch Board',
        state,
      }),
    ),
  );
}

describe('L1: SchemaCard type: "sketch" 2D Vector Whiteboard Block', () => {
  it('supports all 7 primitives and auto-snaps arrow from/to onto rect and ellipse boundaries', () => {
    const block: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      id: 'board-1',
      title: '今日工作看板',
      subtitle: '7 种矢量图元验证',
      width: 640,
      height: 360,
      style: 'clean',
      shapes: [
        {
          id: 'box-a',
          kind: 'rect',
          x: 24,
          y: 30,
          w: 160,
          h: 90,
          label: '队列分区',
          text: '完成 Schema 校验',
          color: 'blue',
          fill: true,
        },
        {
          id: 'ell-b',
          kind: 'ellipse',
          x: 340,
          y: 35,
          w: 180,
          h: 80,
          text: '核心指标 92%',
          color: 'green',
          fill: true,
        },
        {
          id: 'arr-ab',
          kind: 'arrow',
          from: 'box-a',
          to: 'ell-b',
          label: '合流',
          color: 'teal',
        },
        {
          id: 'line-div',
          kind: 'line',
          points: [
            [24, 150],
            [600, 150],
          ],
          color: 'gray',
          dashed: true,
        },
        {
          id: 'txt-note',
          kind: 'text',
          x: 24,
          y: 170,
          w: 240,
          text: '批注：保持严格 0 FPS 静止',
          color: 'orange',
        },
        {
          id: 'poly-badge',
          kind: 'polygon',
          points: [
            [360, 175],
            [430, 195],
            [400, 250],
            [335, 225],
          ],
          text: 'P0',
          color: 'violet',
          fill: true,
        },
        {
          id: 'curve-trend',
          kind: 'curve',
          points: [
            [460, 230],
            [510, 170],
            [560, 220],
            [610, 175],
          ],
          color: 'pink',
        },
      ],
    };

    const normalized = layoutSketchBlock(block);
    expect(normalized.shapes).toHaveLength(7);

    const boxById = new Map<string, ShapeBox>();
    for (const s of normalized.shapes) {
      if (s.kind !== 'line' && s.kind !== 'arrow') {
        boxById.set(s.id, resolveShapeBox(s, normalized.width));
      }
    }

    const arrowShape = normalized.shapes.find((s) => s.id === 'arr-ab')!;
    const pts = resolveConnectorPoints(arrowShape, boxById);
    expect(pts).toHaveLength(2);
    // Arrow should start near right edge of box-a (24+160=184) and end near left edge of ell-b (340)
    expect(pts[0][0]).toBeGreaterThanOrEqual(182);
    expect(pts[0][0]).toBeLessThanOrEqual(190);
    expect(pts[1][0]).toBeGreaterThanOrEqual(334);
    expect(pts[1][0]).toBeLessThanOrEqual(342);

    const scene = buildSketchRenderScene(normalized);
    expect(scene.shapes).toHaveLength(7);
    for (const item of scene.shapes) {
      if (item.shape.kind === 'text') {
        expect(item.textLayout?.lines.length).toBeGreaterThan(0);
      } else {
        expect(item.strokePaths.length).toBeGreaterThan(0);
      }
    }

    const html = renderLocalizedCard({ blocks: [block] });
    expect(html).toContain('data-testid="schema-sketch-svg"');
    expect(html).toContain('viewBox="0 0 640 274"');
    expect(html).toContain('队列分区');
    expect(html).toContain('核心指标 92%');
    expect(html).toContain('合流');
  });

  it('produces deterministic hand-drawn paths from shape.id seed without jitter and differs from clean style', () => {
    const block: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      title: 'Style Compare',
      shapes: [
        { id: 'stable-rect', kind: 'rect', x: 20, y: 20, w: 180, h: 80, text: 'Alpha', color: 'blue' },
        { id: 'stable-ell', kind: 'ellipse', x: 240, y: 20, w: 140, h: 80, text: 'Beta', color: 'red' },
      ],
    };

    const norm = layoutSketchBlock(block);
    const clean1 = buildSketchRenderScene(norm, 'clean');
    const hand1 = buildSketchRenderScene(norm, 'hand');
    const hand2 = buildSketchRenderScene(norm, 'hand');

    expect(hashSketchSeed('stable-rect')).toBe(hand1.shapes[0].seed);
    expect(hand1.shapes[0].strokePaths).toEqual(hand2.shapes[0].strokePaths);
    expect(hand1.shapes[1].strokePaths).toEqual(hand2.shapes[1].strokePaths);
    expect(clean1.shapes[0].strokePaths).not.toEqual(hand1.shapes[0].strokePaths);
  });

  it('enforces the 10-color semantic whitelist and silently falls back illegal/hex colors to default', () => {
    expect(SKETCH_COLORS).toEqual([
      'default',
      'gray',
      'red',
      'orange',
      'yellow',
      'green',
      'teal',
      'blue',
      'violet',
      'pink',
    ]);
    const coerceColor = (rawColor: unknown) => {
      const [coerced] = coerceRichBlocks([
        { type: 'sketch', shapes: [{ id: 'c', kind: 'rect', color: rawColor }] },
      ]);
      return (coerced as RichSketchBlock).shapes[0].color;
    };
    for (const c of SKETCH_COLORS) {
      expect(coerceColor(c)).toBe(c);
    }
    expect(coerceColor('  BLUE ')).toBe('blue');
    expect(coerceColor('#ff0000')).toBe('red');
    expect(coerceColor('rgb(255, 0, 0)')).toBe('default');
    expect(coerceColor('var(--ph-danger)')).toBe('default');
    expect(coerceColor('magenta')).toBe('pink');
    expect(coerceColor(null)).toBe('default');
  });

  it('truncates shapes to MAX_SKETCH_SHAPES (300), drops unknown kinds, and clamps extreme coordinates/sizes', () => {
    const shapes = Array.from({ length: 340 }, (_, idx) => ({
      id: `s-${idx}`,
      kind: 'rect' as const,
      x: 99999,
      y: -99999,
      w: 12000,
      h: 40,
      size: 200,
      color: idx % 2 === 0 ? 'teal' : '#123456',
    }));
    const [coerced] = coerceRichBlocks([
      {
        type: 'sketch',
        width: 9999,
        height: 10,
        shapes: [
          { id: 'bad-kind', kind: 'star', x: 0, y: 0, w: 40, h: 40 },
          ...shapes,
        ],
      },
    ]);
    const norm = layoutSketchBlock(coerced as RichSketchBlock);

    // bad-kind dropped from first 300, total capped at <= 300
    expect(norm.width).toBe(2000);
    expect(norm.height).toBe(80);
    expect(norm.shapes.length).toBeLessThanOrEqual(MAX_SKETCH_SHAPES);
    expect(norm.shapes.some((s) => s.id === 'bad-kind')).toBe(false);
    expect(norm.shapes[0].x).toBe(MAX_SKETCH_COORD);
    expect(norm.shapes[0].y).toBe(-2000);
    expect(norm.shapes[0].w).toBe(MAX_SKETCH_DIM);
    expect(norm.shapes[0].size).toBe(36);
    expect(norm.shapes[0].color).toBe('teal');
    expect(norm.shapes[1].color).toBe('blue');
  });

  it('wraps mixed Chinese and English text cleanly within target width via wrapSketchText', () => {
    const mixed = wrapSketchText('API 网关延迟 P95 降至 18ms，已通过自动化回归验证', 110, 13);
    expect(mixed.length).toBeGreaterThan(1);
    expect(mixed.join('')).toContain('18ms');
    expect(mixed.join('')).toContain('回归验证');

    const longWord = wrapSketchText('supercalifragilisticexpialidocious', 90, 13);
    expect(longWord.length).toBeGreaterThan(1);
    expect(longWord.join('')).toBe('supercalifragilisticexpialidocious');

    const explicitNewlines = wrapSketchText('第一行\n第二行', 300, 13);
    expect(explicitNewlines).toEqual(['第一行', '第二行']);
  });

  it('escapes XSS payloads as pure React SVG text with zero dangerouslySetInnerHTML', () => {
    const sketchSource = fs.readFileSync(
      path.join(process.cwd(), 'src/features/widgets/renderers/schema-blocks/SketchBlockView.tsx'),
      'utf8',
    );
    expect(sketchSource).not.toContain('dangerouslySetInnerHTML');

    const html = renderLocalizedCard({
      blocks: [
        {
          type: 'sketch',
          title: '<script>alert(1)</script>',
          shapes: [
            {
              id: 'xss-box',
              kind: 'rect',
              x: 16,
              y: 16,
              w: 220,
              h: 90,
              label: '<img src=x onerror=alert(1)>',
              text: 'javascript:alert(document.cookie)',
              color: 'red',
            },
          ],
        },
      ],
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('href=');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('javascript:alert(');
    expect(html).toContain('document.cookie)');
  });

  it('supports Living Graph sizing and offline graphVideo Canvas2D fallback rendering', () => {
    const sketchBlock: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      title: '架构对照',
      width: 480,
      height: 260,
      shapes: [
        { id: 'a', kind: 'rect', x: 16, y: 16, w: 120, h: 60, text: '输入', color: 'blue', fill: true },
        { id: 'b', kind: 'ellipse', x: 240, y: 20, w: 140, h: 60, text: '输出 99%', color: 'green', fill: true },
        { id: 'e', kind: 'arrow', from: 'a', to: 'b', color: 'teal' },
      ],
    };

    const nodeSize = estimateGraphNodeSize(
      {
        id: 'n1',
        title: 'Sketch Node',
        status: 'decided',
        tags: [],
        blocks: [sketchBlock],
        createdSeq: 1,
        updatedSeq: 1,
        history: [],
      },
      true,
    );
    expect(nodeSize.w).toBeGreaterThanOrEqual(280);
    expect(nodeSize.h).toBeGreaterThanOrEqual(160);

    const ops: string[] = [];
    const mockCtx = {
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => ops.push('beginPath'),
      closePath: () => ops.push('closePath'),
      rect: () => ops.push('rect'),
      clip: () => ops.push('clip'),
      moveTo: () => ops.push('moveTo'),
      lineTo: () => ops.push('lineTo'),
      arcTo: () => ops.push('arcTo'),
      ellipse: () => ops.push('ellipse'),
      fill: () => ops.push('fill'),
      stroke: () => ops.push('stroke'),
      fillRect: () => ops.push('fillRect'),
      fillText: () => ops.push('fillText'),
      setLineDash: () => ops.push('setLineDash'),
      measureText: (txt: string) => ({ width: txt.length * 6 }),
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textAlign: 'left',
      textBaseline: 'top',
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;

    const palette: GraphVideoThemePalette = {
      mode: 'dark',
      canvasBg: '#0b0c0f',
      surface: '#13151a',
      surfaceElevated: '#1b1e25',
      border: 'rgba(255,255,255,0.1)',
      borderStrong: 'rgba(255,255,255,0.2)',
      textPrimary: '#f3f4f6',
      textSecondary: '#9ca3af',
      textMuted: '#6b7280',
      accent: '#7c8cf8',
      accentSoft: 'rgba(124,140,248,0.16)',
      success: '#34d399',
      warning: '#fbbf24',
      danger: '#fb7185',
      exploring: '#60a5fa',
      evolves: '#a78bfa',
      decidedAmber: '#f59e0b',
      fontSans: 'sans-serif',
      fontMono: 'monospace',
    };

    drawRichNodeBlocksPreview(mockCtx, [sketchBlock], 10, 10, 300, 180, palette);
    expect(ops).toContain('ellipse');
    expect(ops).toContain('fillText');
    expect(ops).toContain('stroke');
  });
});
