import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RichFlowBlock, RichSketchBlock } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import { computeFlowLayout } from '../src/features/widgets/renderers/schema-blocks';
import {
  buildSketchRenderScene,
  coerceRichBlocks,
  layoutSketchBlock,
} from '../src/features/widgets/renderers/schemaBlocks';

function intersectionArea(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

const OBSERVER_74CFEC10_DIRTY_SKETCH = {
  type: 'sketch' as const,
  id: 'hypothesis-shift-sketch',
  columns: 2,
  layout: 'free' as const,
  shapes: [
    {
      id: 'old-hyp-router',
      kind: 'rect' as const,
      label: '旧假设（已推翻）',
      text: '路由器配置异常或上游网络故障导致断网',
      color: 'gray' as const,
      fill: true,
    },
    {
      id: 'new-hyp-local',
      kind: 'rect' as const,
      label: '新方向（本机隔离）',
      text: '1. 本地 IP 冲突 / 网络栈状态损坏\\n2. Wi-Fi 驱动/芯片静默丢包（WoW 切换吻合恢复时间）\\n3. utun 虚拟网卡路由劫持/环路或资源耗尽',
      color: 'teal' as const,
      fill: true,
    },
  ],
  style: 'clean' as const,
};

describe('L1: Issue #447 Sketch Auto-Stack, Implicit Container & Literal Newline Fixes', () => {
  it('upgrades coordinate-less persisted layout: "free" sketch (observer-acp-74cfec10) to 2-column stack and unescapes \\n', () => {
    // 1. Direct layoutSketchBlock fallback on persisted dirty JSON (without prior coercion)
    const normalized = layoutSketchBlock(OBSERVER_74CFEC10_DIRTY_SKETCH);
    expect(normalized.layout).toBe('stack');
    expect(normalized.columns).toBe(2);

    const oldHyp = normalized.shapes.find((s) => s.id === 'old-hyp-router')!;
    const newHyp = normalized.shapes.find((s) => s.id === 'new-hyp-local')!;
    expect(oldHyp.y).toBe(newHyp.y);
    expect(oldHyp.x + oldHyp.w).toBeLessThan(newHyp.x);
    expect(oldHyp.h).toBe(newHyp.h);
    expect(intersectionArea(oldHyp, newHyp)).toBe(0);

    expect(newHyp.text).not.toContain('\\n');
    expect(newHyp.text).toContain('\n2. Wi-Fi');
    expect(newHyp.text).toContain('\n3. utun');

    // 2. Render scene splits 1. / 2. / 3. onto separate lines
    const scene = buildSketchRenderScene(normalized);
    const newHypRender = scene.shapes.find((s) => s.shape.id === 'new-hyp-local')!;
    const lines = newHypRender.textLayout?.lines ?? [];
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => l.startsWith('1.'))).toBe(true);
    expect(lines.some((l) => l.startsWith('2.'))).toBe(true);
    expect(lines.some((l) => l.startsWith('3.'))).toBe(true);
    expect(lines.join('\n')).not.toContain('\\n');

    // 3. Ingestion boundary also normalizes to stack
    const [coerced] = coerceRichBlocks([OBSERVER_74CFEC10_DIRTY_SKETCH]);
    expect((coerced as RichSketchBlock).layout).toBe('stack');

    // 4. SSR markup renders data-sketch-layout="stack" with zero literal \n2. / \n3.
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: '断网排查终结',
          state: { blocks: [OBSERVER_74CFEC10_DIRTY_SKETCH] },
        }),
      ),
    );
    expect(html).toContain('data-sketch-layout="stack"');
    expect(html).not.toContain('\\n2.');
    expect(html).not.toContain('\\n3.');
  });

  it('de-overlaps same-origin solid cards with explicit free coordinates instead of misclassifying as parent-child', () => {
    const block: RichSketchBlock = {
      id: 'same-origin-overlap',
      layout: 'free',
      width: 560,
      height: 260,
      shapes: [
        {
          id: 'small-card',
          kind: 'rect',
          x: 16,
          y: 16,
          w: 260,
          h: 70,
          label: '小卡片',
          text: '共享 (16, 16) 起点',
          color: 'gray',
          fill: true,
        },
        {
          id: 'large-card',
          kind: 'rect',
          x: 16,
          y: 16,
          w: 320,
          h: 180,
          label: '大卡片',
          text: '包围盒大于小卡片且两者都有正文，必须作为同级兄弟强制解叠',
          color: 'teal',
          fill: true,
        },
      ],
    };

    const norm = layoutSketchBlock(block);
    expect(norm.layout).toBe('free');
    const small = norm.shapes.find((s) => s.id === 'small-card')!;
    const large = norm.shapes.find((s) => s.id === 'large-card')!;
    expect(intersectionArea(small, large)).toBe(0);
    expect(large.y).toBeGreaterThanOrEqual(small.y + small.h + 15);
  });

  it('preserves valid implicit zone containers (no body text, inset padding) and explicit group nesting', () => {
    const norm = layoutSketchBlock({
      layout: 'free',
      width: 640,
      height: 280,
      shapes: [
        {
          id: 'zone-implicit',
          kind: 'rect',
          x: 16,
          y: 16,
          w: 280,
          h: 200,
          label: '合法隐式分区',
          dashed: true,
        },
        {
          id: 'child-implicit',
          kind: 'rect',
          x: 32,
          y: 52,
          w: 220,
          h: 72,
          text: '内缩子卡片',
          fill: true,
        },
        {
          id: 'zone-explicit',
          kind: 'rect',
          x: 320,
          y: 16,
          w: 280,
          h: 200,
          label: '显式 group 分区',
        },
        {
          id: 'child-explicit',
          kind: 'rect',
          x: 336,
          y: 56,
          w: 220,
          h: 72,
          text: '显式引用子卡',
          group: 'zone-explicit',
          fill: true,
        },
      ],
    });

    const scene = buildSketchRenderScene(norm);
    const zoneImp = scene.shapes.find((s) => s.shape.id === 'zone-implicit')!;
    const childImp = scene.shapes.find((s) => s.shape.id === 'child-implicit')!;
    const zoneExp = scene.shapes.find((s) => s.shape.id === 'zone-explicit')!;
    const childExp = scene.shapes.find((s) => s.shape.id === 'child-explicit')!;

    expect(zoneImp.fillMode).toBe('none');
    expect(zoneImp.labelLayout?.y).toBeLessThan(childImp.shape.y);
    expect(childImp.shape.y).toBe(52);

    expect(zoneExp.fillMode).toBe('none');
    expect(childExp.shape.y).toBe(56);
    expect(zoneExp.shape.x + zoneExp.shape.w).toBeGreaterThanOrEqual(childExp.shape.x + childExp.shape.w);
  });

  it('unescapes double-escaped newlines in flow nodes while protecting backtick code and Windows paths', () => {
    const rawFlow = {
      type: 'flow' as const,
      id: 'flow-newline-test',
      nodes: [
        {
          id: 'n1',
          label: '1. 检查 `\\n` 保护\\n2. 路径 C:\\new\\file.ts 保留',
          sub: '步骤 A\\n步骤 B',
        },
      ],
      edges: [],
    };

    const [coerced] = coerceRichBlocks([rawFlow]);
    const flow = coerced as RichFlowBlock;
    expect(flow.nodes![0].label).toBe('1. 检查 `\\n` 保护\n2. 路径 C:\\new\\file.ts 保留');
    expect(flow.nodes![0].sublabel).toBe('步骤 A\n步骤 B');

    // Direct computeFlowLayout fallback on un-coerced persisted flow block
    const layout = computeFlowLayout({
      direction: 'LR',
      nodes: [
        {
          id: 'n-persisted',
          label: '1. 第一步\\n2. 第二步\\n3. 第三步',
          sublabel: 'A\\nB',
        },
      ],
      edges: [],
    });
    expect(layout.nodes[0].labelLines).toEqual(['1. 第一步', '2. 第二步', '3. 第三步']);
    expect(layout.nodes[0].sublabelLines).toEqual(['A', 'B']);
  });
});
