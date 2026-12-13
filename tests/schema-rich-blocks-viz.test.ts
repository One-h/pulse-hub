import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import {
  formatBarChartDeltaPercent,
  normalizeBarChartBlock,
  normalizeMediaCompareBlock,
  normalizeTimelineBlock,
  normalizeTimelineStatus,
  toggleChecklistItemInState,
  validateImageSource,
} from '../src/features/widgets/renderers/schemaBlocks';
import type { WidgetPermissions } from '@contracts';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const VALID_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

function renderLocalizedCard(
  state: Record<string, unknown>,
  options?: {
    locale?: ResolvedLocale;
    permissions?: WidgetPermissions;
    title?: string;
  },
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale: options?.locale ?? 'zh-CN' },
      React.createElement(SchemaCard, {
        title: options?.title ?? 'Visual Rich Blocks Card',
        state,
        permissions: options?.permissions,
      }),
    ),
  );
}

describe('L1: SchemaCard bar_chart Normalization & Rendering', () => {
  it('normalizes finite/negative/empty values, auto-calculates max, and computes delta percentages safely', () => {
    expect(formatBarChartDeltaPercent(38, 100)).toEqual({
      deltaPercent: -62,
      deltaLabel: '-62%',
    });
    expect(formatBarChartDeltaPercent(128, 100)).toEqual({
      deltaPercent: 28,
      deltaLabel: '+28%',
    });
    expect(formatBarChartDeltaPercent(100, 100)).toEqual({
      deltaPercent: 0,
      deltaLabel: '0%',
    });
    expect(formatBarChartDeltaPercent(100.5, 100)).toEqual({
      deltaPercent: 0.5,
      deltaLabel: '+0.5%',
    });
    expect(formatBarChartDeltaPercent(42, 0)).toEqual({
      deltaPercent: null,
      deltaLabel: null,
    });
    expect(formatBarChartDeltaPercent(0, 0)).toEqual({
      deltaPercent: 0,
      deltaLabel: '0%',
    });

    const normalized = normalizeBarChartBlock({
      type: 'bar_chart',
      label: '  Build Latency  ',
      unit: 'ms',
      items: [
        { label: 'Shard 1', value: 38, compareValue: 100, compareLabel: 'v1.0', hint: 'Warm cache' },
        { label: 'Shard 2', value: -15, compareValue: Number.NaN },
        { label: 'Shard 3', value: Number.POSITIVE_INFINITY, compareValue: 50 },
        { label: '   ', value: 20 },
      ],
    });

    expect(normalized.orientation).toBe('horizontal');
    expect(normalized.label).toBe('Build Latency');
    expect(normalized.unit).toBe('ms');
    expect(normalized.showDelta).toBe(true);
    expect(normalized.hasComparison).toBe(true);
    expect(normalized.max).toBe(100);
    expect(normalized.items).toHaveLength(3);
    expect(normalized.items[0]).toMatchObject({
      label: 'Shard 1',
      value: 38,
      compareValue: 100,
      compareLabel: 'v1.0',
      deltaLabel: '-62%',
      deltaTone: 'success',
      hint: 'Warm cache',
    });
    expect(normalized.items[1]).toMatchObject({
      label: 'Shard 2',
      value: 0,
      compareValue: undefined,
      deltaLabel: null,
    });
    expect(normalized.items[2]).toMatchObject({
      label: 'Shard 3',
      value: 0,
      compareValue: 50,
      deltaLabel: '-100%',
    });

    const empty = normalizeBarChartBlock({ type: 'bar_chart', items: [] });
    expect(empty.items).toEqual([]);
    expect(empty.max).toBe(1);
    expect(empty.hasComparison).toBe(false);
  });

  it('renders horizontal comparison bars with delta badges, vertical bars, and localized empty fallback', () => {
    const html = renderLocalizedCard({
      blocks: [
        {
          type: 'bar_chart',
          label: '冷启动耗时对比',
          unit: 'ms',
          items: [
            { label: '核心渲染', value: 380, compareValue: 1000, compareLabel: '优化前', hint: '按需挂载' },
            { label: '包体积解析', value: 128, compareValue: 100, tone: 'warning' },
          ],
        },
        {
          type: 'bar_chart',
          label: 'CI 分片耗时',
          unit: 's',
          orientation: 'vertical',
          showDelta: false,
          items: [
            { label: 'Shard 1', value: 42, compareValue: 60 },
            { label: 'Shard 2', value: 58, valueLabel: '58s', tone: 'accent' },
          ],
        },
        {
          type: 'bar_chart',
          label: '空图表',
          items: [],
        },
      ],
    });

    expect(html).toContain('data-orientation="horizontal"');
    expect(html).toContain('data-orientation="vertical"');
    expect(html).toContain('schema-bar-track-pair');
    expect(html).toContain('-62%');
    expect(html).toContain('+28%');
    expect(html).toContain('1000ms');
    expect(html).toContain('380ms');
    expect(html).toContain('按需挂载');
    expect(html).toContain('schema-bar-vertical-grid');
    expect(html).toContain('58s');
    // showDelta: false suppresses delta on the vertical chart (-30%)
    expect(html).not.toContain('-30%');
    expect(html).toContain('暂无对比数据');

    const enEmpty = renderLocalizedCard(
      { blocks: [{ type: 'bar_chart', items: [] }] },
      { locale: 'en-US' },
    );
    expect(enEmpty).toContain('No chart data available');
    expect(enEmpty).not.toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('L1/L2: SchemaCard media_compare Normalization, Image URL Security & Rendering', () => {
  it('infers slider/gallery modes, clamps initialPosition, and validates columns', () => {
    const inferredSlider = normalizeMediaCompareBlock({
      before: { src: VALID_PNG_DATA_URL },
      after: { src: VALID_WEBP_DATA_URL },
      initialPosition: 140,
    });
    expect(inferredSlider.mode).toBe('slider');
    expect(inferredSlider.initialPosition).toBe(100);

    const clampedNeg = normalizeMediaCompareBlock({
      before: { src: VALID_PNG_DATA_URL },
      after: { src: VALID_WEBP_DATA_URL },
      initialPosition: -25,
    });
    expect(clampedNeg.initialPosition).toBe(0);

    const defaultPos = normalizeMediaCompareBlock({
      before: { src: VALID_PNG_DATA_URL },
      after: { src: VALID_WEBP_DATA_URL },
      initialPosition: Number.NaN,
    });
    expect(defaultPos.initialPosition).toBe(50);

    const inferredGallery = normalizeMediaCompareBlock({
      items: [{ src: VALID_PNG_DATA_URL, caption: 'Shot 1', tag: 'UI' }],
      columns: 3,
    });
    expect(inferredGallery.mode).toBe('gallery');
    expect(inferredGallery.columns).toBe(3);
  });

  it('allows safe raster data:image/*, blob:, controlled local raster assets, and allowlisted http(s), while blocking XSS & unsafe URLs', () => {
    // Allowed safe sources
    expect(validateImageSource(VALID_PNG_DATA_URL, { network: [] }).ok).toBe(true);
    expect(validateImageSource(VALID_WEBP_DATA_URL, { network: [] }).ok).toBe(true);
    expect(validateImageSource('blob:http://127.0.0.1:4820/550e8400-e29b', { network: [] }).ok).toBe(true);
    expect(validateImageSource('blob:https://tauri.localhost/abc-123', { network: [] }).ok).toBe(true);
    expect(validateImageSource('blob:null/opaque-uuid-123', { network: [] }).ok).toBe(true);
    expect(validateImageSource('/assets/preview-before.png', { network: [] }).ok).toBe(true);
    expect(validateImageSource('./assets/screenshots/after.webp', { network: [] }).ok).toBe(true);
    expect(validateImageSource('asset://localhost/shots/ui-v2.png', { network: [] }).ok).toBe(true);
    expect(
      validateImageSource('https://cdn.example.com/shots/after.png', {
        network: ['cdn.example.com'],
      }).ok,
    ).toBe(true);

    // Blocked dangerous / unauthorized sources
    expect(validateImageSource('javascript:alert(1)', { network: [] }).ok).toBe(false);
    expect(validateImageSource('  JaVaScRiPt:alert(1)', { network: [] }).ok).toBe(false);
    expect(validateImageSource('data:image/svg+xml,<svg onload="alert(1)">', { network: [] }).ok).toBe(false);
    expect(validateImageSource('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+', { network: [] }).ok).toBe(false);
    expect(validateImageSource('data:text/html,<script>alert(1)</script>', { network: [] }).ok).toBe(false);
    expect(validateImageSource('blob:javascript:alert(1)', { network: [] }).ok).toBe(false);
    expect(validateImageSource('blob:data:image/svg+xml,<svg/>', { network: [] }).ok).toBe(false);
    expect(validateImageSource('/assets/../etc/passwd.png', { network: [] }).ok).toBe(false);
    expect(validateImageSource('/assets/evil.svg', { network: [] }).ok).toBe(false);
    expect(validateImageSource('asset://localhost/../../secret.png', { network: [] }).ok).toBe(false);
    expect(validateImageSource('asset://localhost/vector.svg', { network: [] }).ok).toBe(false);
    expect(validateImageSource('//evil.example/a.png', { network: [] }).ok).toBe(false);
    expect(validateImageSource('file:///etc/passwd', { network: [] }).ok).toBe(false);
    expect(
      validateImageSource('https://cdn.example.com/malicious.svg', {
        network: ['cdn.example.com'],
      }).ok,
    ).toBe(false);
    expect(
      validateImageSource('https://unlisted.example.com/shot.png', { network: [] }).ok,
    ).toBe(false);
    expect(
      validateImageSource('http://169.254.169.254/latest/meta-data.png', {
        network: ['169.254.169.254'],
      }).ok,
    ).toBe(false);
  });

  it('renders localized slider default labels, gallery items, and blocks unsafe URLs with zero <img> injection', () => {
    const zhSlider = renderLocalizedCard(
      {
        blocks: [
          {
            type: 'media_compare',
            label: 'UI 改版前后对比',
            before: { src: VALID_PNG_DATA_URL },
            after: { src: VALID_WEBP_DATA_URL },
            initialPosition: 35,
          },
        ],
      },
      { locale: 'zh-CN' },
    );
    expect(zhSlider).toContain('data-mode="slider"');
    expect(zhSlider).toContain('改前');
    expect(zhSlider).toContain('改后');
    expect(zhSlider).toContain('aria-valuenow="35"');
    expect(zhSlider).toContain('clip-path:inset(0 65% 0 0)');

    const enSlider = renderLocalizedCard(
      {
        blocks: [
          {
            type: 'media_compare',
            before: { src: VALID_PNG_DATA_URL },
            after: { src: VALID_WEBP_DATA_URL },
          },
        ],
      },
      { locale: 'en-US' },
    );
    expect(enSlider).toContain('Before');
    expect(enSlider).toContain('After');
    expect(enSlider).toContain('aria-valuenow="50"');
    expect(enSlider).not.toMatch(/[\u4e00-\u9fff]/);

    const blockedSlider = renderLocalizedCard({
      blocks: [
        {
          type: 'media_compare',
          before: { src: 'javascript:alert(1)' },
          after: { src: 'data:image/svg+xml,<svg onload=alert(1)>' },
        },
      ],
    });
    expect(blockedSlider).toContain('schema-image-blocked');
    expect(blockedSlider).not.toContain('<img');
    expect(blockedSlider).not.toContain('javascript:');
    expect(blockedSlider).not.toContain('alert(1)');

    const mixedGallery = renderLocalizedCard({
      blocks: [
        {
          type: 'media_compare',
          label: '视觉验收画廊',
          columns: 3,
          items: [
            { src: VALID_PNG_DATA_URL, caption: '浅色主题', tag: 'Light' },
            { src: 'data:image/svg+xml,<svg/>', caption: 'Unsafe SVG' },
          ],
        },
      ],
    });
    expect(mixedGallery).toContain('data-mode="gallery"');
    expect(mixedGallery).toContain('data-columns="3"');
    expect(mixedGallery).toContain('浅色主题');
    expect(mixedGallery).toContain('schema-media-gallery-blocked');
    expect(mixedGallery.match(/<img\b/g)?.length).toBe(1);
    expect(mixedGallery).not.toContain('src="data:image/svg+xml');
  });
});

describe('L1: SchemaCard timeline Normalization, 5 Statuses & Nesting Compatibility', () => {
  it('normalizes all 5 canonical statuses plus aliases and renders timeline rails & badges', () => {
    expect(normalizeTimelineStatus('done')).toBe('done');
    expect(normalizeTimelineStatus('completed')).toBe('done');
    expect(normalizeTimelineStatus('active')).toBe('active');
    expect(normalizeTimelineStatus('in_progress')).toBe('active');
    expect(normalizeTimelineStatus('warning')).toBe('warning');
    expect(normalizeTimelineStatus('warn')).toBe('warning');
    expect(normalizeTimelineStatus('error')).toBe('error');
    expect(normalizeTimelineStatus('failed')).toBe('error');
    expect(normalizeTimelineStatus('pending')).toBe('pending');
    expect(normalizeTimelineStatus('unknown')).toBe('pending');

    const normalized = normalizeTimelineBlock({
      label: '发版流水线',
      compact: true,
      items: [
        { id: 's1', title: '构建镜像', status: 'done', time: '14:01', badge: '2m10s' },
        { id: 's2', title: '灰度放量', status: 'active', time: '14:05', detail: '当前流量 20%' },
        { id: 's3', title: '告警巡检', status: 'warning', badge: '1 warn' },
        { id: 's4', title: '回归校验', status: 'error', detail: '1 case failed' },
        { id: 's5', title: '全量发布', status: 'pending', time: '待执行' },
        { title: '   ' },
      ],
    });
    expect(normalized.compact).toBe(true);
    expect(normalized.items).toHaveLength(5);
    expect(normalized.items.map((i) => i.status)).toEqual([
      'done',
      'active',
      'warning',
      'error',
      'pending',
    ]);

    const html = renderLocalizedCard({
      blocks: [
        {
          type: 'timeline',
          label: '发版流水线',
          compact: true,
          items: normalized.items,
        },
      ],
    });

    expect(html).toContain('data-compact="true"');
    expect(html).toContain('data-status="done"');
    expect(html).toContain('data-status="active"');
    expect(html).toContain('data-status="warning"');
    expect(html).toContain('data-status="error"');
    expect(html).toContain('data-status="pending"');
    expect(html).toContain('schema-timeline-connector');
    expect(html).toContain('构建镜像');
    expect(html).toContain('当前流量 20%');
    expect(html).toContain('1 warn');
  });

  it('renders all 3 new blocks seamlessly nested inside tabs, row, and grid while preserving checklist toggling', () => {
    const state = {
      title: 'Release Report',
      blocks: [
        {
          type: 'tabs',
          defaultTab: 'viz',
          tabs: [
            {
              id: 'viz',
              label: 'Overview',
              blocks: [
                {
                  type: 'row',
                  children: [
                    {
                      type: 'bar_chart',
                      label: 'Latency',
                      unit: 'ms',
                      items: [{ label: 'P95', value: 40, compareValue: 100 }],
                    },
                    {
                      type: 'timeline',
                      label: 'Stages',
                      items: [
                        { title: 'Build', status: 'done' },
                        { title: 'Deploy', status: 'active' },
                      ],
                    },
                  ],
                },
                {
                  type: 'grid',
                  columns: 2,
                  children: [
                    {
                      type: 'media_compare',
                      before: { src: VALID_PNG_DATA_URL, label: 'v1' },
                      after: { src: VALID_WEBP_DATA_URL, label: 'v2' },
                    },
                    {
                      type: 'checklist',
                      label: 'Gate',
                      items: [{ id: 'ok', label: 'Visual approved', checked: false }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const html = renderLocalizedCard(state, { locale: 'en-US' });
    expect(html).toContain('schema-bar-chart-block');
    expect(html).toContain('-60%');
    expect(html).toContain('schema-timeline-block');
    expect(html).toContain('schema-media-slider');
    expect(html).toContain('Visual approved');

    // Checklist inside nested tabs -> grid still toggles immutably
    const toggled = toggleChecklistItemInState(state, [0, 'viz', 1, 1], 0);
    const tabs = (toggled.blocks as Array<{ tabs: Array<{ blocks: Array<{ children: Array<{ items?: Array<{ checked: boolean }> }> }> }> }>)[0];
    expect(tabs.tabs[0].blocks[1].children[1].items?.[0].checked).toBe(true);
  });

  it('enforces 0 FPS static rendering and --ph-* CSS token isolation across new viz modules', () => {
    const files = [
      'src/features/widgets/renderers/schema-blocks/BarChartBlockView.tsx',
      'src/features/widgets/renderers/schema-blocks/MediaCompareBlockView.tsx',
      'src/features/widgets/renderers/schema-blocks/TimelineBlockView.tsx',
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
    // Strict 0 FPS: no infinite CSS animations or keyframes
    expect(vizCss).not.toContain('@keyframes');
    expect(vizCss).not.toContain('infinite');
    // Consumes --ph-* design tokens
    expect(vizCss).toContain('--ph-surface-elevated');
    expect(vizCss).toContain('--ph-card-accent');
    expect(vizCss).toContain('--ph-success');
    expect(vizCss).toContain('--ph-warning');
    expect(vizCss).toContain('--ph-danger');
  });
});
