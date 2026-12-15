import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import { computeFlowLayout, type FlowLayoutNode } from '../src/features/widgets/renderers/schema-blocks';
import {
  coerceRichBlocks,
  toggleChecklistItemInState,
} from '../src/features/widgets/renderers/schemaBlocks';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';

function renderLocalizedCard(
  state: Record<string, unknown>,
  options?: { locale?: ResolvedLocale; title?: string },
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale: options?.locale ?? 'zh-CN' },
      React.createElement(SchemaCard, {
        title: options?.title ?? 'Composite Engineering Brief',
        state,
      }),
    ),
  );
}

function rectsOverlap(a: FlowLayoutNode, b: FlowLayoutNode): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

function assertNoNodeOverlaps(nodes: FlowLayoutNode[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      expect(
        rectsOverlap(nodes[i], nodes[j]),
        `nodes "${nodes[i].id}" and "${nodes[j].id}" must not overlap`,
      ).toBe(false);
    }
  }
}

function segmentIntersectsNode(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  node: FlowLayoutNode,
): boolean {
  // Shrink rect slightly by 1px so touching an endpoint border is not treated as cutting through
  const minX = node.x + 1;
  const maxX = node.x + node.width - 1;
  const minY = node.y + 1;
  const maxY = node.y + node.height - 1;

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, p1.x - minX],
    [dx, maxX - p1.x],
    [-dy, p1.y - minY],
    [dy, maxY - p1.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

describe('L1: SchemaCard callout Normalization & Rendering', () => {
  it('normalizes tones/aliases, trims fields, and skips blank titles safely', () => {
    expect(coerceRichBlocks([{ type: 'callout', title: '   ' }])).toEqual([]);
    expect(coerceRichBlocks([null])).toEqual([]);

    expect(
      coerceRichBlocks([
        {
          type: 'callout',
          title: '  根因已确认  ',
          detail: '  请将 `maxRetries=1` 调整为指数退避  ',
          badge: '  P0 阻断  ',
          tone: 'danger',
        },
      ])[0],
    ).toEqual({
      type: 'callout',
      title: '根因已确认',
      detail: '请将 `maxRetries=1` 调整为指数退避',
      badge: 'P0 阻断',
      tone: 'danger',
    });

    // Runtime alias normalization via coerceRichBlocks
    expect(
      (coerceRichBlocks([{ type: 'callout', title: 'Warn', tone: 'warn' }])[0] as { tone?: string })
        ?.tone,
    ).toBe('warning');
    expect(
      (coerceRichBlocks([{ type: 'callout', title: 'OK', tone: 'ok' }])[0] as { tone?: string })
        ?.tone,
    ).toBe('success');
    expect(
      (coerceRichBlocks([{ type: 'callout', title: 'Default' }])[0] as { tone?: string })?.tone,
    ).toBeUndefined();
  });

  it('renders semantic callout banners with badge, inline code detail, and XSS link blocking', () => {
    const html = renderLocalizedCard({
      blocks: [
        {
          type: 'callout',
          badge: '根因定位',
          tone: 'danger',
          title: '连接池耗尽由重试风暴触发',
          detail: '当 `status = failed` 且 `maxRetries=1` 被绕过时，请求会立即重入队列；[禁止脚本](javascript:alert(1))。',
        },
        {
          type: 'callout',
          badge: '观察项',
          tone: 'warning',
          title: '灰度流量 20% 存在轻微尾延迟抖动',
        },
        {
          type: 'callout',
          badge: '已验证',
          tone: 'success',
          title: '熔断补丁已消除队列堆积',
          detail: '涉及 `src/worker/retryGuard.ts`',
        },
      ],
    });

    expect(html).toContain('data-testid="schema-callout"');
    expect(html).toContain('schema-callout-tone-danger');
    expect(html).toContain('schema-callout-tone-warning');
    expect(html).toContain('schema-callout-tone-success');
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="note"');
    expect(html).toContain('根因定位');
    expect(html).toContain('连接池耗尽由重试风暴触发');
    expect(html).toContain('<code class="schema-md-code">status = failed</code>');
    expect(html).toContain('<code class="schema-md-code">maxRetries=1</code>');
    expect(html).toContain('schema-md-blocked-link');
    expect(html).not.toContain('javascript:alert(1)');
  });
});

describe('L1: SchemaCard flow Normalization & Pure Layout Engine', () => {
  it('lays out sequential chain cleanly in both LR and TB directions with zero overlap', () => {
    const base = {
      type: 'flow' as const,
      nodes: [
        { id: 'n1', label: '接收请求', sublabel: 'POST /jobs' },
        { id: 'n2', label: '参数校验', tone: 'accent' as const },
        { id: 'n3', label: '入队调度', sublabel: 'queue=default' },
        { id: 'n4', label: '执行成功', tone: 'success' as const },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'valid' },
        { from: 'n2', to: 'n3' },
        { from: 'n3', to: 'n4', label: 'ok', tone: 'success' as const },
      ],
    };

    const lr = computeFlowLayout({ ...base, direction: 'LR' });
    expect(lr.direction).toBe('LR');
    expect(lr.nodes).toHaveLength(4);
    expect(lr.edges).toHaveLength(3);
    assertNoNodeOverlaps(lr.nodes);
    for (let i = 1; i < lr.nodes.length; i += 1) {
      expect(lr.nodes[i].x).toBeGreaterThan(lr.nodes[i - 1].x + lr.nodes[i - 1].width);
      expect(lr.nodes[i].rank).toBe(i);
    }
    expect(lr.edges.every((e) => e.kind === 'forward')).toBe(true);

    const tb = computeFlowLayout({ ...base, direction: 'TB' });
    expect(tb.direction).toBe('TB');
    assertNoNodeOverlaps(tb.nodes);
    for (let i = 1; i < tb.nodes.length; i += 1) {
      expect(tb.nodes[i].y).toBeGreaterThan(tb.nodes[i - 1].y + tb.nodes[i - 1].height);
      expect(tb.nodes[i].rank).toBe(i);
    }
  });

  it('lays out branch-and-merge diamond symmetrically with zero overlap', () => {
    const layout = computeFlowLayout({
      direction: 'LR',
      nodes: [
        { id: 'entry', label: '网关入口' },
        { id: 'fast', label: '缓存命中', tone: 'success' },
        { id: 'slow', label: '回源查询', tone: 'warning' },
        { id: 'resp', label: '统一响应', tone: 'accent' },
      ],
      edges: [
        { from: 'entry', to: 'fast', label: 'hit' },
        { from: 'entry', to: 'slow', label: 'miss' },
        { from: 'fast', to: 'resp' },
        { from: 'slow', to: 'resp' },
      ],
    });

    assertNoNodeOverlaps(layout.nodes);
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    expect(byId.get('entry')!.rank).toBe(0);
    expect(byId.get('fast')!.rank).toBe(1);
    expect(byId.get('slow')!.rank).toBe(1);
    expect(byId.get('resp')!.rank).toBe(2);
    // Entry and merge node should be vertically centered relative to the 2 middle branches
    expect(Math.abs(byId.get('entry')!.cy - byId.get('resp')!.cy)).toBeLessThan(1);
  });

  it('routes multi-step back-edges strictly along outer arcs without intersecting intermediate node boxes (LR & TB)', () => {
    const graph = {
      nodes: [
        { id: 'ingest', label: '任务入队', tone: 'accent' as const },
        { id: 'exec', label: 'Worker 执行', sublabel: 'timeout=3s' },
        { id: 'fail', label: '标记失败', sublabel: 'status=failed', tone: 'danger' as const },
        { id: 'guard', label: '重试守卫', sublabel: 'maxRetries=1', tone: 'warning' as const },
        { id: 'dlq', label: '死信队列', tone: 'muted' as const },
      ],
      edges: [
        { from: 'ingest', to: 'exec' },
        { from: 'exec', to: 'fail', label: '超时' },
        { from: 'fail', to: 'guard' },
        { from: 'guard', to: 'dlq', label: '超限' },
        // Inner multi-step back-edge: guard -> exec (skips fail)
        { from: 'guard', to: 'exec', label: '重试回环', dashed: true, tone: 'warning' as const },
        // Outer multi-step back-edge: dlq -> ingest (skips exec, fail, guard)
        { from: 'dlq', to: 'ingest', label: '人工重放', dashed: true, tone: 'danger' as const },
      ],
    };

    const lr = computeFlowLayout({ ...graph, direction: 'LR' });
    assertNoNodeOverlaps(lr.nodes);
    const lrBackEdges = lr.edges.filter((e) => e.kind === 'back');
    expect(lrBackEdges).toHaveLength(2);

    const innerBack = lrBackEdges.find((e) => e.from === 'guard' && e.to === 'exec')!;
    const outerBack = lrBackEdges.find((e) => e.from === 'dlq' && e.to === 'ingest')!;
    expect(innerBack).toBeDefined();
    expect(outerBack).toBeDefined();

    // Outer rail Y coordinates must lie strictly below all node boxes, with outer loop further out
    const innerRailY = Math.max(...innerBack.points.map((p) => p.y));
    const outerRailY = Math.max(...outerBack.points.map((p) => p.y));
    expect(innerRailY).toBeGreaterThan(lr.nodeBounds.maxY);
    expect(outerRailY).toBeGreaterThan(innerRailY);

    // No segment of either back-edge may cut through any intermediate node box
    for (const backEdge of lrBackEdges) {
      for (let i = 0; i < backEdge.points.length - 1; i += 1) {
        const p1 = backEdge.points[i];
        const p2 = backEdge.points[i + 1];
        for (const node of lr.nodes) {
          if (node.id === backEdge.from || node.id === backEdge.to) continue;
          expect(
            segmentIntersectsNode(p1, p2, node),
            `LR back-edge ${backEdge.from}->${backEdge.to} crossed node ${node.id}`,
          ).toBe(false);
        }
      }
    }

    // Same invariant for TB direction (outer rail strictly to the right of nodeBounds.maxX)
    const tb = computeFlowLayout({ ...graph, direction: 'TB' });
    assertNoNodeOverlaps(tb.nodes);
    const tbBackEdges = tb.edges.filter((e) => e.kind === 'back');
    expect(tbBackEdges).toHaveLength(2);
    for (const backEdge of tbBackEdges) {
      const railX = Math.max(...backEdge.points.map((p) => p.x));
      expect(railX).toBeGreaterThan(tb.nodeBounds.maxX);
      for (let i = 0; i < backEdge.points.length - 1; i += 1) {
        const p1 = backEdge.points[i];
        const p2 = backEdge.points[i + 1];
        for (const node of tb.nodes) {
          if (node.id === backEdge.from || node.id === backEdge.to) continue;
          expect(
            segmentIntersectsNode(p1, p2, node),
            `TB back-edge ${backEdge.from}->${backEdge.to} crossed node ${node.id}`,
          ).toBe(false);
        }
      }
    }
  });

  it('routes blocked forward skip edges along top/left outer corridor without crossing intermediate nodes', () => {
    const lr = computeFlowLayout({
      direction: 'LR',
      nodes: [
        { id: 'a', label: '入口' },
        { id: 'b', label: '中间步骤' },
        { id: 'c', label: '降级终点' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'a', to: 'c', label: '熔断直通', dashed: true },
      ],
    });
    assertNoNodeOverlaps(lr.nodes);
    const skip = lr.edges.find((e) => e.from === 'a' && e.to === 'c')!;
    expect(skip.kind).toBe('forward-skip');
    const railY = Math.min(...skip.points.map((p) => p.y));
    expect(railY).toBeLessThan(lr.nodeBounds.minY);
    const midNode = lr.nodes.find((n) => n.id === 'b')!;
    for (let i = 0; i < skip.points.length - 1; i += 1) {
      expect(segmentIntersectsNode(skip.points[i], skip.points[i + 1], midNode)).toBe(false);
    }
  });

  it('routes back-edge from upper branch through inter-rank gutter without intersecting lower sibling node', () => {
    const lr = computeFlowLayout({
      direction: 'LR',
      nodes: [
        { id: 'start', label: '起点' },
        { id: 'top', label: '上分支' },
        { id: 'bottom', label: '下分支' },
      ],
      edges: [
        { from: 'start', to: 'top' },
        { from: 'start', to: 'bottom' },
        { from: 'top', to: 'start', label: '上分支回退', dashed: true },
      ],
    });
    assertNoNodeOverlaps(lr.nodes);
    const back = lr.edges.find((e) => e.from === 'top' && e.to === 'start')!;
    expect(back.kind).toBe('back');
    const bottomNode = lr.nodes.find((n) => n.id === 'bottom')!;
    for (let i = 0; i < back.points.length - 1; i += 1) {
      expect(segmentIntersectsNode(back.points[i], back.points[i + 1], bottomNode)).toBe(false);
    }
  });

  it('gracefully handles dangling edges, self-loops, duplicate node IDs, and empty nodes', () => {
    const layout = computeFlowLayout({
      nodes: [
        { id: 'a', label: '第一步' },
        { id: 'a', label: '重复节点应忽略' },
        { id: 'b', label: '第二步' },
        { id: '  ', label: '无效 ID' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'b', label: '自旋重试' },
        { from: 'a', to: 'ghost', label: '悬空目标' },
        { from: 'missing', to: 'b', label: '悬空源' },
      ],
    });

    expect(layout.nodes).toHaveLength(2);
    expect(layout.nodes[0].label).toBe('第一步');
    expect(layout.edges).toHaveLength(2);
    const selfLoop = layout.edges.find((e) => e.from === 'b' && e.to === 'b');
    expect(selfLoop?.kind).toBe('self');
    expect(selfLoop?.path).toContain('C ');
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);

    // Empty nodes fallback
    const emptyLayout = computeFlowLayout({ nodes: [], edges: [{ from: 'x', to: 'y' }] });
    expect(emptyLayout.nodes).toEqual([]);
    expect(emptyLayout.edges).toEqual([]);
    expect(emptyLayout.width).toBe(0);

    const zhEmptyHtml = renderLocalizedCard({
      blocks: [{ type: 'flow', label: '空流程', nodes: [], edges: [] }],
    });
    expect(zhEmptyHtml).toContain('暂无流程节点');

    const enEmptyHtml = renderLocalizedCard(
      { blocks: [{ type: 'flow', nodes: [], edges: [] }] },
      { locale: 'en-US' },
    );
    expect(enEmptyHtml).toContain('No flow steps');
    expect(enEmptyHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('L1: SchemaCard Nesting, Tab Linking & 0 FPS Token Compliance', () => {
  it('renders callout & flow cleanly inside row, grid, and tabs while wiring clickable targetTab nodes', () => {
    const state = {
      title: '复合研发简报卡',
      blocks: [
        {
          type: 'callout',
          badge: '阻断结论',
          tone: 'danger',
          title: '心跳超时导致重试风暴',
          detail: '定位在 `retryPolicy.ts` 与 `queueWorker.ts`',
        },
        {
          type: 'flow',
          label: '故障因果链路',
          direction: 'LR',
          nodes: [
            { id: 'root', label: '配置漂移', targetTab: 'root-cause', tone: 'warning' },
            { id: 'fix', label: '修复方案', tone: 'success' },
            { id: 'orphan', label: '普通步骤' },
          ],
          edges: [
            { from: 'root', to: 'fix' },
            { from: 'fix', to: 'orphan' },
            { from: 'orphan', to: 'root', label: '回环', dashed: true },
          ],
        },
        {
          type: 'tabs',
          defaultTab: 'root-cause',
          tabs: [
            {
              id: 'root-cause',
              label: '根因分析',
              blocks: [
                {
                  type: 'row',
                  children: [
                    { type: 'callout', title: '行内嵌套 Callout', tone: 'warning' },
                    {
                      type: 'checklist',
                      label: '排查项',
                      items: [{ id: 'c1', label: '复现超时重试', checked: false }],
                    },
                  ],
                },
              ],
            },
            {
              id: 'fix',
              label: '修复步骤',
              blocks: [
                {
                  type: 'grid',
                  columns: 2,
                  children: [
                    { type: 'callout', title: '网格嵌套 Callout', tone: 'success' },
                    {
                      type: 'flow',
                      direction: 'TB',
                      nodes: [
                        { id: 'p1', label: '加退避' },
                        { id: 'p2', label: '回归验证' },
                      ],
                      edges: [{ from: 'p1', to: 'p2' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const html = renderLocalizedCard(state);
    expect(html).toContain('schema-callout-block');
    expect(html).toContain('schema-flow-svg');
    // Explicit targetTab="root-cause" and id-matched tab "fix" are clickable; "orphan" is not
    expect(html).toContain('data-node-id="root" data-tone="warning" data-clickable="true" data-target-tab="root-cause"');
    expect(html).toContain('data-node-id="fix" data-tone="success" data-clickable="true" data-target-tab="fix"');
    expect(html).toContain('data-node-id="orphan" data-tone="default" data-clickable="false"');
    expect(html).toContain('行内嵌套 Callout');

    // Nested checklist toggle remains intact
    const toggled = toggleChecklistItemInState(state, [2, 'root-cause', 0, 1], 0);
    const tabs = (toggled.blocks as Array<{ tabs: Array<{ blocks: Array<{ children: Array<{ items?: Array<{ checked: boolean }> }> }> }> }>)[2];
    expect(tabs.tabs[0].blocks[0].children[1].items?.[0].checked).toBe(true);
  });

  it('enforces 0 FPS static rendering and --ph-* CSS token usage across new modules', () => {
    const files = [
      'src/features/widgets/renderers/schema-blocks/FlowBlockView.tsx',
      'src/features/widgets/renderers/schema-blocks/flowLayout.ts',
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(src).not.toContain('requestAnimationFrame');
      expect(src).not.toContain('setInterval');
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toContain('new Function');
    }

    const vizCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/widgets/renderers/schema-rich-blocks-viz.css'),
      'utf8',
    );
    expect(vizCss).not.toContain('@keyframes');
    expect(vizCss).not.toContain('infinite');
    expect(vizCss).toContain('.schema-callout-block');
    expect(vizCss).toContain('.schema-flow-svg');
    expect(vizCss).toContain('--ph-callout-tone');
    expect(vizCss).toContain('--ph-flow-node-tone');
  });
});
