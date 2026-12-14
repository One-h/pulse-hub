import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { estimateGraphNodeSize } from '@features/artifacts/graph/model/artifactGraph';
import { drawRichNodeBlocksPreview } from '@features/artifacts/video-export/model/graphVideo/richNodeRenderer';
import type { GraphVideoThemePalette } from '@features/artifacts/video-export/model/graphVideo/types';
import { layoutRichDocument } from '@features/artifacts/video-export/model/richVideo/planner';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import {
  buildSketchRenderScene,
  computeRequiredClosedShapeHeight,
  normalizeSketchBlock,
  type SketchBlock,
} from '../src/features/widgets/renderers/schemaBlocks';
import {
  resolveConnectorPoints,
  resolveShapeBox,
  type ShapeBox,
} from '../src/features/widgets/renderers/schema-blocks/sketchLayout';
import { I18nProvider } from '@shared/i18n';

function makeReproSketch(overrides?: Partial<SketchBlock>): SketchBlock {
  return {
    type: 'sketch',
    id: 'sec-overview',
    title: '开发观察：画布语义分区框 (#353)',
    width: 560,
    style: 'clean',
    layout: 'free',
    shapes: [
      {
        id: 'goal',
        kind: 'rect',
        x: 16,
        y: 16,
        w: 528,
        h: 56,
        label: '核心目标',
        text: '画布分区支持折叠、拖拽对齐与语义着色',
        color: 'blue',
        fill: true,
      },
      {
        id: 'branch',
        kind: 'rect',
        x: 16,
        y: 88,
        w: 250,
        h: 48,
        label: '分支与提交',
        text: 'feat/issue-353-canvas-zones\n已完成 ZoneRenderer + 单元测试回归',
        color: 'teal',
        fill: true,
      },
      {
        id: 'env-note',
        kind: 'rect',
        x: 282,
        y: 88,
        w: 254,
        h: 48,
        label: '运行态观察',
        text: '本地 Vite + Chrome 无头验收通过\n静止态维持 0 FPS / 0 控制台报错',
        color: 'green',
        fill: true,
      },
    ],
    ...overrides,
  };
}

describe('L1: Issue #355 Sketch Free-Layout Autofit, Collision Shift & Tight Height Clamping', () => {
  it('expands under-sized free-layout leaf boxes to fit label + wrapped text and tightly hugs contentMaxY when height is omitted', () => {
    const repro = makeReproSketch();
    const normalized = normalizeSketchBlock(repro);
    const scene = buildSketchRenderScene(normalized);

    expect(normalized.layout).toBe('free');
    expect(scene.height).toBe(normalized.height);
    // Must NOT fall back to 340px leaving ~200px of dark empty void
    expect(scene.height).toBeGreaterThanOrEqual(170);
    expect(scene.height).toBeLessThanOrEqual(215);

    const branch = scene.shapes.find((s) => s.shape.id === 'branch')!;
    const envNote = scene.shapes.find((s) => s.shape.id === 'env-note')!;
    const goal = scene.shapes.find((s) => s.shape.id === 'goal')!;

    expect(branch.shape.h).toBeGreaterThan(48);
    expect(branch.shape.h).toBeGreaterThanOrEqual(
      computeRequiredClosedShapeHeight(branch.shape, branch.shape.w),
    );
    expect(envNote.shape.h).toBeGreaterThan(48);
    expect(envNote.shape.h).toBeGreaterThanOrEqual(
      computeRequiredClosedShapeHeight(envNote.shape, envNote.shape.w),
    );

    // Every rendered line (label + wrapped body) must stay strictly inside its box
    for (const item of [goal, branch, envNote]) {
      expect(item.textLayout).not.toBeNull();
      const lines = item.textLayout!.lines;
      const lastBaseline =
        item.textLayout!.startY + (lines.length - 1) * item.textLayout!.lineHeight;
      expect(lastBaseline + item.textLayout!.fontSize * 0.35).toBeLessThan(
        item.shape.y + item.shape.h - 4,
      );
    }

    // Side-by-side cards stay horizontally aligned on the same row
    expect(branch.shape.y).toBe(envNote.shape.y);

    // Scene height matches contentMaxY + 20 tightly
    const contentMaxY = Math.max(
      goal.shape.y + goal.shape.h,
      branch.shape.y + branch.shape.h,
      envNote.shape.y + envNote.shape.h,
    );
    expect(scene.height).toBe(Math.ceil(contentMaxY + 20));

    // Shared callers (SchemaCard SSR, RichVideo planner, Living Graph sizing, Canvas2D preview) stay consistent
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: '观察卡片',
          state: { blocks: [repro] },
        }),
      ),
    );
    expect(html).toContain(`viewBox="0 0 560 ${scene.height}"`);

    const docLayout = layoutRichDocument({ blocks: [repro] }, 620);
    expect(docLayout.totalHeight).toBeLessThan(315);

    const nodeSize = estimateGraphNodeSize(
      {
        id: 'n-repro',
        title: 'Repro',
        status: 'verified',
        tags: [],
        blocks: [repro],
        createdSeq: 1,
        updatedSeq: 1,
        history: [],
      },
      false,
    );
    expect(nodeSize.h).toBeLessThan(280);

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
    drawRichNodeBlocksPreview(mockCtx, [repro], 10, 10, 300, 260, palette);
    expect(ops).toContain('fillText');
    expect(ops).toContain('stroke');
  });

  it('contracts oversized explicit height (> contentMaxY + 60) and expands undersized explicit height to prevent bottom clipping', () => {
    const oversized = normalizeSketchBlock(makeReproSketch({ height: 380 }));
    const undersized = normalizeSketchBlock(makeReproSketch({ height: 110 }));
    const contentMaxY = Math.max(...oversized.shapes.map((s) => s.y + s.h));

    // Oversized explicit height (> contentMaxY + 60) shrinks to contentMaxY + 24
    expect(oversized.height).toBe(Math.ceil(contentMaxY + 24));
    expect(oversized.height).toBeLessThan(220);

    // Undersized explicit height expands to contentMaxY + 20
    expect(undersized.height).toBe(Math.ceil(contentMaxY + 20));

    // Compliant explicit height within [contentMaxY + 20, contentMaxY + 60] is preserved
    const compliantTargetH = Math.ceil(contentMaxY + 42);
    const compliant = normalizeSketchBlock(makeReproSketch({ height: compliantTargetH }));
    expect(compliant.height).toBe(compliantTargetH);
  });

  it('shifts colliding lower shapes smoothly, expands enclosing parent frames, and snaps from->to arrows onto updated borders', () => {
    const block: SketchBlock = {
      type: 'sketch',
      id: 'collision-and-frame-test',
      width: 560,
      layout: 'free',
      shapes: [
        {
          id: 'outer-frame',
          kind: 'rect',
          x: 16,
          y: 16,
          w: 320,
          h: 164,
          label: '核心处理域',
          color: 'gray',
          dashed: true,
        },
        {
          id: 'top-box',
          kind: 'rect',
          x: 32,
          y: 52,
          w: 288,
          h: 44,
          label: '步骤一：输入解析',
          text: '当长文本在自由布局内折行超过 3 行时，例如包含多条文件路径 src/components/schema-blocks/sketchLayout.ts 与状态说明，必须自动撑高并顺移下方兄弟卡片。',
          color: 'blue',
          fill: true,
        },
        {
          id: 'bottom-box',
          kind: 'rect',
          x: 32,
          y: 112,
          w: 288,
          h: 52,
          label: '步骤二：输出落盘',
          text: '保持原有 16px 间距不被压盖',
          color: 'teal',
          fill: true,
        },
        {
          id: 'side-sibling',
          kind: 'ellipse',
          x: 360,
          y: 52,
          w: 176,
          h: 48,
          label: '旁路校验',
          text: '无水平交集不受左侧下推影响，但自身高度会撑开以容纳全部文字',
          color: 'violet',
          fill: true,
        },
        {
          id: 'outside-footer',
          kind: 'rect',
          x: 16,
          y: 200,
          w: 320,
          h: 44,
          text: '外框下方的独立总结卡片（原间距 20px）',
          color: 'green',
          fill: true,
        },
        {
          id: 'arrow-inner',
          kind: 'arrow',
          from: 'top-box',
          to: 'bottom-box',
          color: 'teal',
        },
        {
          id: 'arrow-outer',
          kind: 'arrow',
          from: 'outer-frame',
          to: 'outside-footer',
          color: 'green',
        },
      ],
    };

    const norm = normalizeSketchBlock(block);
    const scene = buildSketchRenderScene(norm);

    const frame = norm.shapes.find((s) => s.id === 'outer-frame')!;
    const topBox = norm.shapes.find((s) => s.id === 'top-box')!;
    const bottomBox = norm.shapes.find((s) => s.id === 'bottom-box')!;
    const sideSibling = norm.shapes.find((s) => s.id === 'side-sibling')!;
    const footer = norm.shapes.find((s) => s.id === 'outside-footer')!;
    const arrowInner = norm.shapes.find((s) => s.id === 'arrow-inner')!;
    const arrowOuter = norm.shapes.find((s) => s.id === 'arrow-outer')!;

    // 1. top-box expanded significantly beyond 44px
    expect(topBox.h).toBeGreaterThan(100);

    // 2. bottom-box shifted down preserving original 16px gap (112 - (52 + 44) = 16)
    expect(bottomBox.y - (topBox.y + topBox.h)).toBe(16);
    // bottom-box also expanded to fit label + body cleanly
    expect(bottomBox.h).toBeGreaterThanOrEqual(64);

    // 3. outer-frame expanded to keep wrapping bottom-box cleanly
    expect(frame.y + frame.h).toBeGreaterThanOrEqual(bottomBox.y + bottomBox.h + 10);

    // 4. outside-footer shifted down preserving original 20px gap below outer-frame (200 - (16 + 164) = 20)
    expect(footer.y - (frame.y + frame.h)).toBe(20);

    // 5. side-sibling (no horizontal overlap with left column) stayed at y=52 and expanded its ellipse height
    expect(sideSibling.y).toBe(52);
    expect(sideSibling.h).toBeGreaterThan(80);

    // 6. Arrows snap tightly onto updated borders
    const boxById = new Map<string, ShapeBox>();
    for (const s of norm.shapes) {
      if (s.kind !== 'arrow' && s.kind !== 'line') {
        boxById.set(s.id, resolveShapeBox(s, norm.width));
      }
    }
    const innerPts = resolveConnectorPoints(arrowInner, boxById);
    expect(innerPts[0][1]).toBeGreaterThanOrEqual(topBox.y + topBox.h);
    expect(innerPts[1][1]).toBeLessThanOrEqual(bottomBox.y);

    const outerPts = resolveConnectorPoints(arrowOuter, boxById);
    expect(outerPts[0][1]).toBeGreaterThanOrEqual(frame.y + frame.h);
    expect(outerPts[1][1]).toBeLessThanOrEqual(footer.y);

    // 7. Canvas height tightly encloses footer + 20px
    expect(scene.height).toBe(Math.ceil(footer.y + footer.h + 20));
  });

  it('preserves compliant layout: "free" coordinates/height and layout: "stack" behavior without regression', () => {
    const compliantFree: SketchBlock = {
      type: 'sketch',
      id: 'compliant-free',
      width: 520,
      height: 220,
      layout: 'free',
      shapes: [
        { id: 'a', kind: 'rect', x: 20, y: 20, w: 200, h: 80, text: '节点 A', color: 'blue' },
        { id: 'b', kind: 'rect', x: 280, y: 20, w: 200, h: 80, text: '节点 B', color: 'green' },
        { id: 'c', kind: 'rect', x: 20, y: 120, w: 460, h: 64, text: '底部汇总节点 C', color: 'teal' },
      ],
    };

    const normFree = normalizeSketchBlock(compliantFree);
    expect(normFree.height).toBe(220);
    expect(normFree.shapes[0]).toMatchObject({ x: 20, y: 20, w: 200, h: 80 });
    expect(normFree.shapes[1]).toMatchObject({ x: 280, y: 20, w: 200, h: 80 });
    expect(normFree.shapes[2]).toMatchObject({ x: 20, y: 120, w: 460, h: 64 });

    const stackBlock: SketchBlock = {
      type: 'sketch',
      id: 'stack-regression',
      layout: 'stack',
      shapes: [
        { id: 's1', kind: 'rect', label: '阶段一', text: '正常自动堆叠', color: 'blue' },
        { id: 's2', kind: 'ellipse', text: '完成', color: 'green' },
        { id: 'e1', kind: 'arrow', from: 's1', to: 's2', color: 'teal' },
      ],
    };
    const normStack = normalizeSketchBlock(stackBlock);
    expect(normStack.layout).toBe('stack');
    expect(normStack.shapes[1].y).toBeGreaterThan(normStack.shapes[0].y + normStack.shapes[0].h);
  });
});
