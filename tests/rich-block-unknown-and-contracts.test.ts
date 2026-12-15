import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RichBlock, WidgetBundle } from '@contracts';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import { coerceRichBlocks } from '../src/features/widgets/renderers/coerceRichBlocks';
import { extractWidgetSemanticModel } from '../src/features/widgets/frame/widgetSemantic';
import { extractArtifactSemanticModel } from '../src/features/artifacts/model/artifactSemantic';

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function renderCard(state: Record<string, unknown>, locale: ResolvedLocale = 'zh-CN'): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(SchemaCard, {
        title: 'All 18 Generated Rich Blocks',
        state,
      }),
    ),
  );
}

describe('L1/L2: Issue #429 Generated @contracts RichBlock Rendering & Unknown Placeholder', () => {
  it('renders all 18 generated RichBlock variants from @contracts plus Unknown placeholder', () => {
    const blocks: RichBlock[] = [
      { type: 'kpi', id: 'b1', label: 'Build Time', value: '12.4', unit: 's', tone: 'success', delta: '-8%' },
      { type: 'progress', id: 'b2', label: 'Test Coverage', value: 86, max: 100, tone: 'accent' },
      { type: 'sparkline', id: 'b3', label: 'Throughput', values: [12, 18, 16, 24, 29], variant: 'area', tone: 'accent' },
      {
        type: 'bar_chart',
        id: 'b4',
        label: 'Latency By Stage',
        unit: 'ms',
        items: [
          { label: 'Parse', value: 18, compareValue: 24 },
          { label: 'Render', value: 42, compareValue: 38 },
        ],
      },
      {
        type: 'status_grid',
        id: 'b5',
        label: 'Services',
        columns: 2,
        items: [
          { label: 'Bus', status: 'healthy', detail: '12ms' },
          { label: 'ACP', status: 'running', detail: '2 sessions' },
        ],
      },
      {
        type: 'table',
        id: 'b6',
        label: 'Builds',
        columns: [
          { key: 'target', label: 'Target' },
          { key: 'status', label: 'Status' },
        ],
        rows: [[{ text: 'macOS', tone: 'success' }, { text: 'passed', badge: true, tone: 'success' }]],
      },
      {
        type: 'checklist',
        id: 'b7',
        label: 'Release Gate',
        items: [
          { id: 'c1', label: 'Typecheck clean', checked: true },
          { id: 'c2', label: 'Visual smoke verified', checked: false },
        ],
      },
      {
        type: 'timeline',
        id: 'b8',
        label: 'Pipeline',
        items: [
          { title: 'Schema Export', status: 'done', time: '12:00' },
          { title: 'Browser Smoke', status: 'active', time: '12:03' },
        ],
      },
      {
        type: 'log',
        id: 'b9',
        label: 'Runner Output',
        entries: [{ time: '12:01', level: 'info', message: 'All 18 blocks validated' }],
      },
      {
        type: 'callout',
        id: 'b10',
        title: 'Schema-First Active',
        detail: 'All rendering reads strongly typed generated contracts directly.',
        badge: 'V3',
        tone: 'accent',
      },
      {
        type: 'flow',
        id: 'b11',
        label: 'Contract Flow',
        direction: 'LR',
        nodes: [
          { id: 'rust', label: 'Rust hub-contracts', state: 'done' },
          { id: 'ts', label: '@contracts TS', state: 'doing' },
        ],
        edges: [{ from: 'rust', to: 'ts', label: 'schema-export' }],
      },
      {
        type: 'sketch',
        id: 'b12',
        title: 'Wireframe Board',
        layout: 'stack',
        width: 520,
        shapes: [
          { id: 's1', kind: 'rect', label: 'Contracts', text: 'Single Source of Truth', color: 'blue', fill: true },
        ],
      },
      {
        type: 'media_compare',
        id: 'b13',
        label: 'Visual Diff',
        mode: 'slider',
        before: { src: SAMPLE_PNG, label: 'Before' },
        after: { src: SAMPLE_PNG, label: 'After' },
      },
      {
        type: 'image',
        id: 'b14',
        src: SAMPLE_PNG,
        alt: 'Tiny pixel',
        caption: 'Raster asset verified',
      },
      {
        type: 'markdown',
        id: 'b15',
        content: '### Notes\nAll **18 variants** work without rendering-side normalizers.',
      },
      {
        type: 'row',
        id: 'b16',
        children: [
          { type: 'kpi', label: 'Errors', value: 0, tone: 'success' },
          { type: 'kpi', label: 'Warnings', value: 0, tone: 'success' },
        ],
      },
      {
        type: 'grid',
        id: 'b17',
        columns: 2,
        children: [
          { type: 'markdown', content: 'Grid Cell A' },
          { type: 'markdown', content: 'Grid Cell B' },
        ],
      },
      {
        type: 'tabs',
        id: 'b18',
        defaultTab: 't1',
        tabs: [
          {
            id: 't1',
            label: 'Summary',
            blocks: [{ type: 'markdown', content: 'Inside Tab 1' }],
          },
        ],
      },
      {
        type: 'future_3d_chart',
        version: 9,
        payload: { points: [1, 2, 3] },
      },
    ];

    const zhHtml = renderCard({ blocks }, 'zh-CN');
    expect(zhHtml).toContain('Build Time');
    expect(zhHtml).toContain('Test Coverage');
    expect(zhHtml).toContain('Latency By Stage');
    expect(zhHtml).toContain('schema-flow-svg');
    expect(zhHtml).toContain('schema-sketch-svg');
    expect(zhHtml).toContain('schema-media-slider');
    expect(zhHtml).toContain('Inside Tab 1');
    expect(zhHtml).toContain('data-testid="schema-unknown-block"');
    expect(zhHtml).toContain('data-unknown-type="future_3d_chart"');
    expect(zhHtml).toContain('不支持的积木块类型：future_3d_chart');
    expect(zhHtml).toContain('data-testid="schema-unknown-copy-json"');
    expect(zhHtml).toContain('复制原始 JSON');

    const enHtml = renderCard({ blocks: [{ type: 'custom_plugin_v2', foo: 'bar' }] }, 'en-US');
    expect(enHtml).toContain('Unsupported block type: custom_plugin_v2');
    expect(enHtml).toContain('Copy raw JSON');
  });

  it('preserves unknown future blocks in coerceRichBlocks and extracts semantic zoom summaries', () => {
    const coerced = coerceRichBlocks([
      { type: 'diagram', label: 'Legacy', nodes: [{ id: 'a', label: 'Start' }], edges: [] },
      { type: 'row', blocks: [{ type: 'kpi', label: 'RPS', value: 420 }] },
      { type: 'future_widget', hello: 'world' },
      null,
      { noType: true },
    ]);

    expect(coerced).toHaveLength(3);
    expect(coerced[0].type).toBe('flow');
    expect(coerced[1]).toEqual({
      type: 'row',
      children: [{ type: 'kpi', label: 'RPS', value: 420 }],
    });
    expect(coerced[2]).toEqual({ type: 'future_widget', hello: 'world' });

    const bundle = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.test.semantic',
          name: 'Semantic Card',
          version: '0.1.0',
          author: 'test',
          renderer: 'schema',
          defaultSize: { w: 360, h: 240 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
        },
        logicJs: null,
        viewJs: null,
        viewHtml: null,
      },
      layout: null,
    } as unknown as WidgetBundle;

    const widgetSem = extractWidgetSemanticModel({
      bundle,
      widgetState: {
        blocks: [
          { type: 'kpi', items: [{ label: 'Latency', value: 18, unit: 'ms', tone: 'success' }] },
          { type: 'callout', title: 'Healthy', detail: 'All systems operational' },
        ],
      },
      locale: 'en-US',
    });
    expect(widgetSem.primaryMetricValue).toBe('18 ms');
    expect(widgetSem.primaryMetricLabel).toBe('Latency');
    expect(widgetSem.summaryText).toContain('Healthy');

    const artifactSem = extractArtifactSemanticModel({
      bundle,
      widgetState: {
        blocks: [{ type: 'callout', title: 'Artifact Ready', detail: 'Generated from contracts' }],
      },
      locale: 'en-US',
    });
    expect(artifactSem.summaryText).toContain('Artifact Ready');
  });
});
