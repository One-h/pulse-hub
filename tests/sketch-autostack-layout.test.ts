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
  layoutSketchBlock,
  SKETCH_LAYOUTS,
  type NormalizedSketchShape,
} from '../src/features/widgets/renderers/schemaBlocks';
import { I18nProvider } from '@shared/i18n';

function shapesOverlap(a: NormalizedSketchShape, b: NormalizedSketchShape): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('L1: SchemaCard sketch Auto-Stack layout engine (#328)', () => {
  it('normalizes layout mode cleanly and falls back illegal values to free', () => {
    const coerceLayout = (layoutVal: unknown) => {
      const [coerced] = coerceRichBlocks([
        { type: 'sketch', layout: layoutVal, shapes: [{ id: 'a', kind: 'rect', x: 32, y: 48, w: 120, h: 64, text: 'Free mode' }] },
      ]);
      return layoutSketchBlock(coerced as RichSketchBlock);
    };
    expect(SKETCH_LAYOUTS).toEqual(['free', 'stack']);
    expect(coerceLayout(undefined).layout).toBe('free');
    expect(coerceLayout('free').layout).toBe('free');
    expect(coerceLayout('  STACK ').layout).toBe('stack');
    expect(coerceLayout('masonry').layout).toBe('free');
    expect(coerceLayout(123).layout).toBe('free');

    const fallbackNorm = coerceLayout('unknown-mode');
    expect(fallbackNorm.layout).toBe('free');
    expect(fallbackNorm.shapes[0].x).toBe(32);
    expect(fallbackNorm.shapes[0].y).toBe(48);
  });

  it('auto-computes dynamic heights for long mixed CJK/English text and prevents vertical overlap', () => {
    const shortBlock: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      layout: 'stack',
      title: '短文本测试',
      shapes: [
        { id: 's1', kind: 'rect', label: '阶段一', text: '短描述', color: 'blue', fill: true },
        { id: 's2', kind: 'rect', label: '阶段二', text: '完成', color: 'green', fill: true },
      ],
    };

    const longBlock: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      layout: 'stack',
      title: '长文本折行与防重叠测试',
      shapes: [
        {
          id: 's1',
          kind: 'rect',
          label: '阶段一 · 根因排查与数据采集',
          text: '当主会话输出长段中英文混排说明时，例如 API Gateway P95 latency spiked to 420ms after worker pool saturation，Auto-Stack 排版引擎必须按实际 wrapSketchText 折行行数自动撑高外框并下推后续节点。',
          color: 'blue',
          fill: true,
        },
        {
          id: 's2',
          kind: 'ellipse',
          label: '关键收敛',
          text: '并发 Worker 限制调整为 5，并启用静态 ImageBitmap 冻结后内存回落 48%',
          color: 'green',
          fill: true,
        },
        {
          id: 'arr-1',
          kind: 'arrow',
          from: 's1',
          to: 's2',
          label: '验证通过',
          color: 'teal',
        },
        {
          id: 's3',
          kind: 'text',
          text: '备注：支持在任意长文本后追加纯文字批注，同样自动换行并计入总高度。',
          color: 'orange',
        },
      ],
    };

    const shortScene = buildSketchRenderScene(layoutSketchBlock(shortBlock));
    const longScene = buildSketchRenderScene(layoutSketchBlock(longBlock));

    expect(longScene.layout).toBe('stack');
    expect(longScene.height).toBeGreaterThan(shortScene.height + 80);

    const s1 = longScene.shapes.find((s) => s.shape.id === 's1')!;
    const s2 = longScene.shapes.find((s) => s.shape.id === 's2')!;
    const s3 = longScene.shapes.find((s) => s.shape.id === 's3')!;
    const arrow = longScene.shapes.find((s) => s.shape.id === 'arr-1')!;

    // Wrapped lines must strictly fit inside their shape height
    expect(s1.textLayout!.lines.length).toBeGreaterThanOrEqual(3);
    const s1TextBottom =
      s1.textLayout!.startY + (s1.textLayout!.lines.length - 1) * s1.textLayout!.lineHeight;
    expect(s1TextBottom).toBeLessThan(s1.shape.y + s1.shape.h);

    expect(s2.textLayout!.lines.length).toBeGreaterThanOrEqual(2);
    const s2TextBottom =
      s2.textLayout!.startY + (s2.textLayout!.lines.length - 1) * s2.textLayout!.lineHeight;
    expect(s2TextBottom).toBeLessThan(s2.shape.y + s2.shape.h);

    // Zero vertical overlap between consecutive shapes & enough room for labeled arrow
    expect(s2.shape.y - (s1.shape.y + s1.shape.h)).toBeGreaterThanOrEqual(36);
    expect(s3.shape.y).toBeGreaterThan(s2.shape.y + s2.shape.h + 10);
    expect(s3.shape.y + s3.shape.h).toBeLessThan(longScene.height);

    // Arrow connects downward from bottom of s1 to top of s2 with midpoint badge
    expect(arrow.shape.points.length).toBeGreaterThanOrEqual(2);
    const firstPt = arrow.shape.points[0];
    const lastPt = arrow.shape.points[arrow.shape.points.length - 1];
    expect(firstPt[1]).toBeGreaterThanOrEqual(s1.shape.y + s1.shape.h);
    expect(lastPt[1]).toBeLessThanOrEqual(s2.shape.y);
    expect(arrow.connectorBadge?.lines.join('')).toContain('验证通过');
  });

  it('wraps grouped children inside explicit and implicit group frames and supports 2-column comparison', () => {
    const block: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      layout: 'stack',
      title: '分组与双列对比',
      shapes: [
        {
          id: 'grp-compare',
          kind: 'rect',
          label: '方案双列对比（columns: 2）',
          color: 'blue',
          dashed: true,
          columns: 2,
        },
        {
          id: 'opt-a',
          kind: 'rect',
          group: 'grp-compare',
          label: '旧版自由坐标',
          text: '需要心算 x/y/w/h，长文案容易溢出边界',
          color: 'orange',
          fill: true,
        },
        {
          id: 'opt-b',
          kind: 'rect',
          group: 'grp-compare',
          label: '新版 Auto-Stack',
          text: '省略 x/y/h，按实际折行自动计算高度并对齐双列',
          color: 'green',
          fill: true,
        },
        {
          id: 'div-1',
          kind: 'line',
          color: 'gray',
          dashed: true,
        },
        {
          id: 'imp-1',
          kind: 'rect',
          group: '阶段二 · 隐式分组',
          text: '未显式声明外框时自动合成虚线分组框',
          color: 'violet',
          fill: true,
        },
        {
          id: 'imp-2',
          kind: 'ellipse',
          group: '阶段二 · 隐式分组',
          text: '零重叠验收 100%',
          color: 'teal',
          fill: true,
        },
        {
          id: 'flow-fan',
          kind: 'arrow',
          from: 'opt-b',
          to: 'imp-2',
          color: 'teal',
        },
      ],
    };

    const norm = layoutSketchBlock(block);
    const scene = buildSketchRenderScene(norm);

    const grp = norm.shapes.find((s) => s.id === 'grp-compare')!;
    const optA = norm.shapes.find((s) => s.id === 'opt-a')!;
    const optB = norm.shapes.find((s) => s.id === 'opt-b')!;
    const imp1 = norm.shapes.find((s) => s.id === 'imp-1')!;
    const imp2 = norm.shapes.find((s) => s.id === 'imp-2')!;
    const implicitFrame = norm.shapes.find((s) => s.label === '阶段二 · 隐式分组')!;

    // Explicit group wraps both optA and optB side-by-side at equal aligned height
    expect(optA.y).toBe(optB.y);
    expect(optA.x + optA.w).toBeLessThan(optB.x);
    expect(optA.h).toBe(optB.h);
    expect(shapesOverlap(optA, optB)).toBe(false);

    expect(optA.x).toBeGreaterThan(grp.x);
    expect(optA.y).toBeGreaterThan(grp.y + 24);
    expect(optB.x + optB.w).toBeLessThan(grp.x + grp.w);
    expect(optA.y + optA.h).toBeLessThan(grp.y + grp.h);

    // Implicit group frame synthesized and wraps imp1 + imp2 vertically
    expect(implicitFrame).toBeDefined();
    expect(imp1.y).toBeGreaterThan(implicitFrame.y + 24);
    expect(imp2.y).toBeGreaterThan(imp1.y + imp1.h);
    expect(imp2.y + imp2.h).toBeLessThan(implicitFrame.y + implicitFrame.h);

    // Group frame must appear before its children in paint order
    const grpIdx = scene.shapes.findIndex((s) => s.shape.id === 'grp-compare');
    const optAIdx = scene.shapes.findIndex((s) => s.shape.id === 'opt-a');
    expect(grpIdx).toBeLessThan(optAIdx);

    // Fan-in S-curve arrow from right column opt-b to imp-2
    const fanArrow = norm.shapes.find((s) => s.id === 'flow-fan')!;
    expect(fanArrow.points.length).toBeGreaterThanOrEqual(2);

    // SSR HTML includes data-sketch-layout="stack"
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: 'Auto-Stack',
          state: { blocks: [block] },
        }),
      ),
    );
    expect(html).toContain('data-sketch-layout="stack"');
    expect(html).toContain('方案双列对比（columns: 2）');
  });

  it('remains compatible with Living Graph sizing and offline graphVideo Canvas2D rendering', () => {
    const stackBlock: { type: 'sketch' } & RichSketchBlock = {
      type: 'sketch',
      title: '节点内嵌竖向白板',
      layout: 'stack',
      shapes: [
        { id: 'n1', kind: 'rect', text: '输入清洗与参数校验', color: 'blue', fill: true },
        { id: 'n2', kind: 'rect', text: '自动排版引擎计算高度与连线', color: 'teal', fill: true },
        { id: 'n3', kind: 'ellipse', text: '0 FPS 静止输出', color: 'green', fill: true },
        { id: 'e1', kind: 'arrow', from: 'n1', to: 'n2', color: 'blue' },
        { id: 'e2', kind: 'arrow', from: 'n2', to: 'n3', color: 'green' },
      ],
    };

    const nodeSize = estimateGraphNodeSize(
      {
        id: 'node-stack',
        title: 'Stack Node',
        status: 'decided',
        tags: [],
        blocks: [stackBlock],
        createdSeq: 1,
        updatedSeq: 1,
        history: [],
      },
      false,
    );
    expect(nodeSize.w).toBeGreaterThanOrEqual(320);
    expect(nodeSize.h).toBeGreaterThanOrEqual(180);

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

    drawRichNodeBlocksPreview(mockCtx, [stackBlock], 10, 10, 320, 220, palette);
    expect(ops).toContain('ellipse');
    expect(ops).toContain('moveTo');
    expect(ops).toContain('lineTo');
    expect(ops).toContain('stroke');
  });
});
