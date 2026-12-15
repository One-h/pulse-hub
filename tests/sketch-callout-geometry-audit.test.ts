import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RichSketchBlock } from '@contracts';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import {
  buildSketchRenderScene,
  coerceRichBlocks,
  layoutSketchBlock,
} from '../src/features/widgets/renderers/schemaBlocks';
import { estimateGraphNodeSize } from '@features/artifacts/graph/model/artifactGraph';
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
        title: '伴随观察复现验收',
        state,
      }),
    ),
  );
}

describe('L1: Issue #331 Sketch Truncation/Ellipse/Auto-Size & Callout Alias Audit', () => {
  it('renders full multi-line label without wrappedLabel[0] truncation, centers ellipse text at 0.7x, and auto-sizes missing w/h without overlap', () => {
    // Real reproduction anomaly payload from lightweight observer model
    const reproSketch = {
      type: 'sketch' as const,
      id: 'repro-331-sketch',
      title: '排查结论白板',
      width: 620,
      height: 360,
      style: 'clean' as const,
      shapes: [
        {
          id: 'rect-label-only',
          kind: 'rect' as const,
          x: 20,
          y: 20,
          // missing w and h; long multi-sentence label without text
          label: '实例：acp-db5436e1 已排查文件：• sketchLayout.ts • sketch.rs • prompts.rs 核心结论：移除单行截断',
          color: 'blue' as const,
          fill: true,
        },
        {
          id: 'ellipse-label-only',
          kind: 'ellipse' as const,
          x: 330,
          y: 20,
          // missing w and h; long multi-line label only on ellipse
          label: '椭圆内收 0.7x 自动折行并垂直水平居中，长文本自动撑开安全高度，严禁漂出顶边',
          color: 'green' as const,
          fill: true,
        },
        {
          id: 'rect-both-wrapped-label',
          kind: 'rect' as const,
          x: 20,
          y: 200,
          w: 240,
          h: 120,
          label: '很长的顶部标题同样支持自动折行并且保留足够安全高度',
          text: '正文内容完整展示，不被顶部标题压盖。',
          color: 'teal' as const,
        },
        {
          id: 'rect-alias',
          kind: 'rect' as const,
          x: 290,
          y: 200,
          width: 280,
          height: 110,
          content: '通过 width/height/content 别名兼容渲染',
          color: 'violet' as const,
        },
      ],
    };

    const [coercedSketch] = coerceRichBlocks([reproSketch]);
    const normalized = layoutSketchBlock(coercedSketch as RichSketchBlock);
    expect(normalized.shapes).toHaveLength(4);

    // Smart fallback dims must expand beyond tiny 140x64 defaults
    const rectLabelOnly = normalized.shapes[0];
    expect(rectLabelOnly.w).toBeGreaterThan(140);
    expect(rectLabelOnly.h).toBeGreaterThan(64);

    const ellipseLabelOnly = normalized.shapes[1];
    expect(ellipseLabelOnly.w).toBeGreaterThan(160);
    expect(ellipseLabelOnly.h).toBeGreaterThan(64);

    // Alias normalization width/height/content -> w/h/text
    const rectAlias = normalized.shapes[3];
    expect(rectAlias.w).toBe(280);
    expect(rectAlias.h).toBe(110);
    expect(rectAlias.text).toBe('通过 width/height/content 别名兼容渲染');

    const scene = buildSketchRenderScene(normalized);

    // 1. Leaf rect with label-only renders all wrapped lines in textLayout (zero wrappedLabel[0] truncation)
    const rectItem = scene.shapes[0];
    expect(rectItem.labelLayout).toBeNull();
    expect(rectItem.textLayout?.lines.length).toBeGreaterThan(1);
    const joinedRectText = rectItem.textLayout?.lines.join('') ?? '';
    expect(joinedRectText).toContain('实例：acp-db5436e1');
    expect(joinedRectText).toContain('已排查文件：•');
    expect(joinedRectText).toContain('移除单行截断');

    // 2. Leaf ellipse with label-only centers inside ellipse (startY well below top border, NOT y+16)
    const ellItem = scene.shapes[1];
    expect(ellItem.labelLayout).toBeNull();
    expect(ellItem.textLayout?.lines.length).toBeGreaterThan(1);
    expect(ellItem.textLayout!.anchor).toBe('middle');
    expect(ellItem.textLayout!.startY).toBeGreaterThan(ellItem.shape.y + 18);
    expect(ellItem.textLayout!.lines.join('')).toContain('严禁漂出顶边');

    // 3. Rect with both wrapped label & text reserves multi-line header height so text stays below label
    const bothItem = scene.shapes[2];
    expect(bothItem.labelLayout?.lines.length).toBeGreaterThan(1);
    const labelBottom =
      bothItem.labelLayout!.y +
      (bothItem.labelLayout!.lines.length - 1) * bothItem.labelLayout!.lineHeight;
    expect(bothItem.textLayout!.startY).toBeGreaterThan(labelBottom);

    // 4. Non-overlapping auto-sized boxes between rect-label-only (x=20..300) and ellipse-label-only (x=330..)
    expect(rectLabelOnly.x + rectLabelOnly.w).toBeLessThan(ellipseLabelOnly.x);

    // 5. Callout content / body / text aliases render non-empty detail body
    const html = renderLocalizedCard({
      blocks: [
        {
          type: 'callout',
          title: '核心判断',
          content: '轻量模型传 content 时正文必须完整显示，不再出现只有标题正文空白。',
          tone: 'warning',
        },
        {
          type: 'callout',
          title: '补充说明',
          body: '通过 body 别名传入的正文同样生效。',
          tone: 'accent',
        },
        reproSketch,
      ],
    });
    expect(html).toContain('data-testid="schema-callout-detail"');
    expect(html).toContain('轻量模型传 content 时正文必须完整显示');
    expect(html).toContain('通过 body 别名传入的正文同样生效。');
    expect(html).toContain('移除单行截断');
    expect(html).toContain('严禁漂出顶边');
    expect(html).toContain('通过 width/height/content 别名兼容渲染');
  });

  it('normalizes callout content/body/text aliases and preserves parent-group top labels without child overlap', () => {
    expect(
      coerceRichBlocks([
        {
          type: 'callout',
          title: 'Alias Content',
          content: '  body via content  ',
        },
      ])[0],
    ).toEqual({
      type: 'callout',
      title: 'Alias Content',
      detail: 'body via content',
    });

    expect(
      (
        coerceRichBlocks([
          {
            type: 'callout',
            title: 'Alias Body',
            body: '  body via body  ',
          },
        ])[0] as { detail?: string }
      )?.detail,
    ).toBe('body via body');

    expect(
      (
        coerceRichBlocks([
          {
            type: 'callout',
            title: 'Alias Text',
            text: '  body via text  ',
          },
        ])[0] as { detail?: string }
      )?.detail,
    ).toBe('body via text');

    // Parent group rect enclosing child shape keeps its label at the top instead of center
    const grouped = layoutSketchBlock({
      width: 480,
      height: 260,
      shapes: [
        {
          id: 'parent',
          kind: 'rect',
          x: 16,
          y: 16,
          w: 300,
          h: 180,
          label: '分组外框标题',
          dashed: true,
        },
        {
          id: 'child',
          kind: 'rect',
          x: 32,
          y: 56,
          w: 140,
          h: 64,
          text: '子卡片',
        },
      ],
    });
    const scene = buildSketchRenderScene(grouped);
    expect(scene.shapes[0].labelLayout).not.toBeNull();
    expect(scene.shapes[0].labelLayout?.y).toBeLessThan(48);
    expect(scene.shapes[0].textLayout).toBeNull();

    // Graph node sizing still handles callout with content alias
    const nodeSize = estimateGraphNodeSize(
      {
        id: 'n1',
        title: 'Node',
        status: 'verified',
        tags: [],
        blocks: [
          {
            type: 'callout',
            title: 'Conclusion',
            detail: 'Detailed explanation passed cleanly via canonical detail field for node sizing.',
          },
        ],
        createdSeq: 1,
        updatedSeq: 1,
        history: [],
      },
      true,
    );
    expect(nodeSize.h).toBeGreaterThan(70);
  });
});
