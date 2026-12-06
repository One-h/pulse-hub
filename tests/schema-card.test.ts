import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { transformLogicSource } from '../src/canvas-runtime/logicCompiler';
import { SchemaCard } from '../src/components/SchemaCard';
import {
  formatLogEntriesForCopy,
  sanitizeMarkdownUrl,
  sanitizeOverrideColor,
  toggleChecklistItemInState,
  validateImageSource,
} from '../src/components/schemaBlocks';
import type { WidgetPermissions } from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function renderCard(
  state: Record<string, unknown>,
  permissions?: WidgetPermissions,
  title = 'Test Schema Card',
): string {
  return renderToStaticMarkup(
    React.createElement(SchemaCard, {
      title,
      state,
      permissions,
    }),
  );
}

describe('L1: SchemaCard Backward Compatibility & Theme Token Overrides', () => {
  it('renders empty fallback when neither blocks, metrics, nor items exist', () => {
    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: 'Test Schema Card',
          state: {},
        }),
      ),
    );
    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(SchemaCard, {
          title: 'Test Schema Card',
          state: {},
        }),
      ),
    );
    expect(zhHtml).toContain('Test Schema Card');
    expect(zhHtml).toContain('等待数据更新…');
    expect(zhHtml).toContain('schema-tone-muted');
    expect(enHtml).toContain('Waiting for data updates…');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('remains 100% backward compatible with legacy metrics, items, subtitle, and footer', () => {
    const html = renderCard({
      title: 'Git Working Tree',
      subtitle: 'origin/main · ↑1 ↓0',
      badge: '2 dirty',
      badgeTone: 'warning',
      metrics: [
        { label: 'Branch', value: 'main', tone: 'accent' },
        { label: 'Changes', value: '2 mod', tone: 'warning' },
      ],
      items: [
        { title: 'src/App.tsx', detail: 'modified', level: 'warning', time: '18:00:01' },
        { title: 'README.md', detail: 'staged', level: 'success' },
      ],
      footer: 'local_command: git · 18:00:01',
    });

    expect(html).toContain('Git Working Tree');
    expect(html).toContain('origin/main · ↑1 ↓0');
    expect(html).toContain('schema-tone-warning');
    expect(html).toContain('schema-metric-row');
    expect(html).toContain('schema-value-accent');
    expect(html).toContain('schema-feed-list');
    expect(html).toContain('schema-dot-success');
    expect(html).toContain('src/App.tsx');
    expect(html).toContain('local_command: git · 18:00:01');
  });

  it('applies sanitized card-level color overrides and rejects unsafe CSS values', () => {
    expect(sanitizeOverrideColor('#101418')).toBe('#101418');
    expect(sanitizeOverrideColor('rgba(124, 140, 248, 0.2)')).toBe('rgba(124, 140, 248, 0.2)');
    expect(sanitizeOverrideColor('var(--ph-accent)')).toBe('var(--ph-accent)');
    expect(sanitizeOverrideColor('color-mix(in srgb, var(--ph-accent) 20%, transparent)')).toBe(
      'color-mix(in srgb, var(--ph-accent) 20%, transparent)',
    );
    expect(sanitizeOverrideColor('red; background-image: url(https://evil.example)')).toBeUndefined();
    expect(sanitizeOverrideColor('expression(alert(1))')).toBeUndefined();

    const html = renderCard({
      overrideBg: '#101418',
      overrideAccent: '#22d3ee',
      overrideBorder: '#334155',
      overrideText: '#f8fafc',
      metrics: [{ label: 'Status', value: 'ok' }],
    });

    expect(html).toContain('--ph-card-bg:#101418');
    expect(html).toContain('--ph-card-accent:#22d3ee');
    expect(html).toContain('--ph-card-border:#334155');
    expect(html).toContain('--ph-card-text:#f8fafc');
    expect(html).toContain('has-override-border');
  });
});

describe('L1: Rich Block Schema Rendering (All 11 Block Types)', () => {
  it('renders kpi, progress, sparkline (area/line/bar), status_grid, table, log, markdown, image, row/grid, tabs, and checklist', () => {
    const html = renderCard(
      {
        title: 'Ops Cockpit',
        badge: 'healthy',
        badgeTone: 'success',
        blocks: [
          {
            type: 'row',
            children: [
              {
                type: 'kpi',
                label: 'Throughput',
                value: 608,
                unit: 'req/s',
                delta: '+12.4%',
                tone: 'accent',
                hint: '5m avg',
              },
              {
                type: 'kpi',
                label: 'Errors',
                value: '0.02%',
                delta: '-0.1%',
                deltaTone: 'success',
              },
            ],
          },
          {
            type: 'grid',
            columns: 2,
            children: [
              {
                type: 'progress',
                label: 'Memory',
                value: 11264,
                max: 16384,
                detail: '11.0 / 16 GB',
              },
              {
                type: 'sparkline',
                label: 'Latency',
                variant: 'bar',
                values: [14, 18, 12, 22, 16],
                valueLabel: '16ms',
              },
            ],
          },
          {
            type: 'sparkline',
            label: 'CPU Area',
            variant: 'area',
            values: [20, 28, 25, 31],
          },
          {
            type: 'sparkline',
            label: 'CPU Line',
            variant: 'line',
            values: [42],
          },
          {
            type: 'status_grid',
            label: 'Services',
            columns: 2,
            items: [
              { label: 'core-bus', status: 'ok', detail: '4ms' },
              { label: 'mcp-server', status: 'warning', detail: 'busy' },
              { label: 'proxy', status: 'danger', detail: 'down' },
              { label: 'agent', status: 'offline', detail: '0MB' },
            ],
          },
          {
            type: 'table',
            label: 'Nodes',
            compact: true,
            columns: [
              { key: 'name', label: 'Node', align: 'left' },
              { key: 'status', label: 'Status', align: 'center' },
              { key: 'p95', label: 'P95', align: 'right' },
            ],
            rows: [
              {
                name: 'edge-01',
                status: { text: 'healthy', tone: 'success', badge: true },
                p95: '18ms',
              },
            ],
          },
          {
            type: 'log',
            label: 'Daemon Log',
            entries: [
              { time: '18:00:00', level: 'info', message: 'booted' },
              '[ERROR] upstream timeout',
            ],
          },
          {
            type: 'markdown',
            content: '## Release Notes\n- **Zero FPS** when idle\n- Run `pnpm test` via [Pulse Hub](https://github.com/One-h/pulse-hub)',
          },
          {
            type: 'image',
            src: VALID_PNG_DATA_URL,
            alt: 'Waveform Snapshot',
            caption: 'Embedded PNG',
          },
          {
            type: 'tabs',
            defaultTab: 'todo',
            tabs: [
              {
                id: 'summary',
                label: 'Summary',
                blocks: [{ type: 'markdown', content: 'Hidden tab' }],
              },
              {
                id: 'todo',
                label: 'Checklist',
                badge: '2',
                blocks: [
                  {
                    type: 'checklist',
                    id: 'release-checks',
                    label: 'Ship Gate',
                    items: [
                      { id: 'c1', label: 'Schema synced', checked: true, meta: 'OK' },
                      { id: 'c2', label: 'PR screenshot', checked: false, meta: 'Pending' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      { network: [] },
    );

    expect(html).toContain('schema-row-block');
    expect(html).toContain('schema-grid-block');
    expect(html).toContain('schema-kpi-value');
    expect(html).toContain('+12.4%');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('11.0 / 16 GB · 69%');
    expect(html).toContain('<polygon');
    expect(html).toContain('<rect');
    expect(html).toContain('schema-status-grid');
    expect(html).toContain('schema-table-badge');
    expect(html).toContain('schema-log-stream');
    expect(html).toContain('[ERROR] upstream timeout');
    expect(html).toContain('<h2 class="schema-md-h2">Release Notes</h2>');
    expect(html).toContain('<strong>Zero FPS</strong>');
    expect(html).toContain('href="https://github.com/One-h/pulse-hub"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(`src="${VALID_PNG_DATA_URL}"`);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('1/2');
    expect(html).toContain('Schema synced');
  });

  it('formats log entries cleanly for clipboard copy', () => {
    const text = formatLogEntriesForCopy([
      { time: '12:00:01', level: 'info', message: 'started' },
      'plain line',
    ]);
    expect(text).toBe('12:00:01 [INFO] started\nplain line');
  });

  it('toggles checklist items immutably at top level and nested inside row/grid/tabs', () => {
    const state = {
      title: 'Tasks',
      blocks: [
        {
          type: 'checklist',
          items: [
            { id: 'a', label: 'First', checked: false },
            { id: 'b', label: 'Second', checked: true },
          ],
        },
        {
          type: 'tabs',
          tabs: [
            {
              id: 't1',
              label: 'Tab 1',
              blocks: [
                {
                  type: 'grid',
                  columns: 2,
                  children: [
                    {
                      type: 'checklist',
                      items: [{ id: 'nested', label: 'Nested item', checked: false }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const nextTop = toggleChecklistItemInState(state, [0], 0);
    expect(nextTop).not.toBe(state);
    expect((nextTop.blocks as Array<{ items: Array<{ checked: boolean }> }>)[0].items[0].checked).toBe(true);
    // Original state must remain untouched
    expect((state.blocks as Array<{ items: Array<{ checked: boolean }> }>)[0].items[0].checked).toBe(false);

    const nextNested = toggleChecklistItemInState(nextTop, [1, 't1', 0, 0], 0);
    const tabsBlock = (nextNested.blocks as Array<{ tabs: Array<{ blocks: Array<{ children: Array<{ items: Array<{ checked: boolean }> }> }> }> }>)[1];
    expect(tabsBlock.tabs[0].blocks[0].children[0].items[0].checked).toBe(true);
    expect(nextNested.title).toBe('Tasks');
  });
});

describe('L2: Markdown & Image XSS / Network Permission Security', () => {
  it('blocks javascript:, data:, vbscript:, and control-char obfuscated links in markdown', () => {
    expect(sanitizeMarkdownUrl('https://github.com/One-h/pulse-hub')).toBe(
      'https://github.com/One-h/pulse-hub',
    );
    expect(sanitizeMarkdownUrl('http://127.0.0.1:4820/api/v1/health')).toBe(
      'http://127.0.0.1:4820/api/v1/health',
    );
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('  JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('java\tscript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('file:///etc/passwd')).toBeNull();

    const html = renderCard({
      blocks: [
        {
          type: 'markdown',
          content: [
            '# Security Check',
            '[bad-js](javascript:alert(1)) and [bad-case](  JaVaScRiPt:alert(2))',
            '[bad-data](data:text/html,<script>alert(3)</script>)',
            '<script>alert(4)</script> <img src=x onerror=alert(5)> <svg onload=alert(6)>',
            '[safe](https://example.com/docs)',
          ].join('\n'),
        },
      ],
    });

    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('JaVaScRiPt:');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg');
    expect(html).toContain('&lt;script&gt;alert(4)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(5)&gt;');
    expect(html).toContain('&lt;svg onload=alert(6)&gt;');
    expect(html).toContain('<span class="schema-md-blocked-link" title="Unsafe URL blocked">bad-js</span> and');
    expect(html).toContain('<span class="schema-md-blocked-link" title="Unsafe URL blocked">bad-data</span>');
    expect(html).toContain('href="https://example.com/docs"');
  });

  it('enforces image allowlist: raster data:image/* or manifest permissions.network only', () => {
    expect(validateImageSource(VALID_PNG_DATA_URL, { network: [] }).ok).toBe(true);

    // Block SVG data URIs (XSS vector), text/html data URIs, javascript:, and file://
    expect(validateImageSource('data:image/svg+xml,<svg onload="alert(1)">', { network: [] }).ok).toBe(false);
    expect(validateImageSource('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+', { network: [] }).ok).toBe(false);
    expect(validateImageSource('data:text/html,<script>alert(1)</script>', { network: [] }).ok).toBe(false);
    expect(validateImageSource('javascript:alert(1)', { network: [] }).ok).toBe(false);
    expect(validateImageSource('file:///etc/passwd', { network: [] }).ok).toBe(false);

    // Block remote HTTP/HTTPS URLs when undeclared in permissions.network
    expect(validateImageSource('https://cdn.example.com/chart.png', { network: [] }).ok).toBe(false);
    expect(
      validateImageSource('https://cdn.example.com/chart.png', { network: ['cdn.example.com'] }).ok,
    ).toBe(true);
    expect(
      validateImageSource('http://127.0.0.1:4820/preview.png', { network: ['127.0.0.1:4820'] }).ok,
    ).toBe(true);

    // Block cloud metadata IP & wildcard entries even if listed
    expect(
      validateImageSource('http://169.254.169.254/latest/meta-data', { network: ['169.254.169.254'] }).ok,
    ).toBe(false);
    expect(
      validateImageSource('https://cdn.example.com/chart.png', { network: ['*'] }).ok,
    ).toBe(false);

    const blockedHtml = renderCard(
      {
        blocks: [
          { type: 'image', src: 'https://untrusted.example.com/pixel.png', alt: 'Blocked' },
          { type: 'image', src: 'data:image/svg+xml,<svg onload="alert(1)">', alt: 'SvgXss' },
        ],
      },
      { network: ['127.0.0.1:4820'] },
    );

    expect(blockedHtml).not.toContain('<img');
    expect(blockedHtml).toContain('schema-image-blocked');
  });

  it('maintains 0 FPS static rendering contract and full theme/override CSS token bindings', () => {
    const schemaCardSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/SchemaCard.tsx'),
      'utf8',
    );
    const schemaBlocksSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/schemaBlocks.ts'),
      'utf8',
    );
    const stylesCss = fs.readFileSync(
      path.join(process.cwd(), 'src/styles/schema-card.css'),
      'utf8',
    );

    for (const src of [schemaCardSrc, schemaBlocksSrc]) {
      expect(src).not.toContain('requestAnimationFrame');
      expect(src).not.toContain('setInterval');
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toContain('new Function');
    }

    expect(stylesCss).toContain('--ph-card-bg');
    expect(stylesCss).toContain('--ph-card-accent');
    expect(stylesCss).toContain('--ph-card-border');
    expect(stylesCss).toContain('--ph-card-text');
    expect(stylesCss).toContain('user-select: text');
  });

  it('renders Daily Dev Briefing Rich Block SchemaCard across all tabs and preserves checklist toggles', async () => {
    const logicSrc = fs.readFileSync(
      path.join(process.cwd(), 'widgets/com.pulsehub.daily-briefing/logic.js'),
      'utf8',
    );
    const transformed = transformLogicSource(logicSrc);
    const onEvent = new Function(
      `"use strict";\n${transformed}\nreturn onEvent;`,
    )() as (
      ev: { topic: string; payload: Record<string, unknown>; ts: number; source: string },
      state: Record<string, unknown>,
      config: Record<string, unknown>,
      meta?: { locale?: 'zh-CN' | 'en-US' },
    ) => Record<string, unknown>;

    const state1 = onEvent(
      { topic: 'system.pulse', payload: { cpuPercent: 32.5 }, ts: 1765000000000, source: 'test' },
      {},
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'zh-CN' },
    );
    const state2 = onEvent(
      {
        topic: 'kanban.updated',
        payload: { action: 'move_task', counts: { todo: 2, doing: 1, done: 6 } },
        ts: 1765000001000,
        source: 'action:kanban',
      },
      state1,
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'zh-CN' },
    );
    const state3 = onEvent(
      {
        topic: 'notes.updated',
        payload: { title: 'Release', snippet: 'All 12 Rich Blocks green' },
        ts: 1765000002000,
        source: 'action:scratchpad',
      },
      state2,
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'zh-CN' },
    );

    const overviewHtml = renderCard(state3, { network: [] }, '每日研发简报');
    expect(overviewHtml).toContain('每日研发简报');
    expect(overviewHtml).toContain('Anson · 深度专注');
    expect(overviewHtml).toContain('schema-row-block');
    expect(overviewHtml).toContain('schema-grid-block');
    expect(overviewHtml).toContain('schema-kpi-value');
    expect(overviewHtml).toContain('role="progressbar"');
    expect(overviewHtml).toContain('<rect');
    expect(overviewHtml).toContain('schema-status-grid');
    expect(overviewHtml).toContain('schema-table-badge');
    expect(overviewHtml).toContain('role="tablist"');

    // Render Checklist tab & Notes tab by temporarily switching defaultTab
    const blocks = state3.blocks as Array<Record<string, unknown>>;
    const tabsBlock = blocks.find((b) => b.type === 'tabs') as {
      type: 'tabs';
      defaultTab: string;
      tabs: Array<{ id: string }>;
    };
    const checklistHtml = renderCard({
      ...state3,
      blocks: blocks.map((b) => (b.type === 'tabs' ? { ...b, defaultTab: 'checklist' } : b)),
    });
    expect(checklistHtml).toContain('schema-checklist-item');
    expect(checklistHtml).toContain('schema-log-stream');
    expect(checklistHtml).toContain('便签同步');

    const notesHtml = renderCard({
      ...state3,
      blocks: blocks.map((b) => (b.type === 'tabs' ? { ...b, defaultTab: 'notes' } : b)),
    });
    expect(notesHtml).toContain('All 12 Rich Blocks green');
    expect(notesHtml).toContain('<blockquote class="schema-md-quote">');
    expect(notesHtml).toContain('<pre class="schema-md-pre">');
    expect(notesHtml).toContain('schema-image-el');

    // Toggle a checklist item and confirm subsequent onEvent preserves it
    const toggled = toggleChecklistItemInState(state3, [2, 'checklist', 0], 2);
    const afterEvent = onEvent(
      { topic: 'system.pulse', payload: { cpuPercent: 40.0 }, ts: 1765000003000, source: 'test' },
      toggled,
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'zh-CN' },
    );
    const enState1 = onEvent(
      { topic: 'system.pulse', payload: { cpuPercent: 32.5 }, ts: 1765000000000, source: 'test' },
      {},
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'en-US' },
    );
    const enState3 = onEvent(
      {
        topic: 'notes.updated',
        payload: { title: 'Release', snippet: 'All 12 Rich Blocks green' },
        ts: 1765000002000,
        source: 'action:scratchpad',
      },
      enState1,
      { engineerName: 'Anson', focusTargetMin: 120 },
      { locale: 'en-US' },
    );
    expect(renderCard(enState3, { network: [] }, 'Daily Dev Briefing')).toContain('Daily Dev Briefing');
    expect(
      renderCard({
        ...enState3,
        blocks: (enState3.blocks as Array<Record<string, unknown>>).map((b) =>
          b.type === 'tabs' ? { ...b, defaultTab: 'checklist' } : b,
        ),
      }),
    ).toContain('Note Sync');
    const afterTabs = (afterEvent.blocks as Array<{ type: string; tabs?: Array<{ id: string; blocks: Array<{ items?: Array<{ checked: boolean }> }> }> }>).find(
      (b) => b.type === 'tabs',
    );
    expect(tabsBlock.tabs.map((t) => t.id)).toEqual(['overview', 'checklist', 'notes']);
    expect(afterTabs?.tabs?.find((t) => t.id === 'checklist')?.blocks[0]?.items?.[2]?.checked).toBe(true);
  });
});
