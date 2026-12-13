import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
} from '../src/canvas-runtime/commandPalette';
import {
  buildContentMatchItems,
  createWorkspaceContentSearchController,
  mergeCommandPaletteContentMatches,
  searchPreviewWorkspaceContent,
  WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS,
} from '../src/canvas-runtime/workspaceContentSearch';
import { CommandPaletteModal } from '../src/components/CommandPaletteModal';
import type {
  AcpSessionCardRecord,
  CanvasInfo,
  CanvasLayoutItem,
  WorkspaceSearchHit,
} from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { I18nProvider } from '@shared/i18n';

const BANNED_DEFAULT_UI_JARGON = [
  'ACP',
  'MCP',
  'HITL',
  'SQLite',
  'com.pulsehub.',
  'canvas-worker',
  'html-sandbox',
  '--ph-',
];

function makeCanvas(id: string, name: string, sortOrder: number): CanvasInfo {
  return { id, name, sortOrder };
}

function makeArtifactBundle(params: {
  widgetId: string;
  artifactId: string;
  title: string;
  kind: 'markdown' | 'rich' | 'graph' | 'html' | 'pr';
  canvasId: string;
  state: Record<string, unknown>;
  viewHtml?: string | null;
}): WidgetBundleDto {
  const layout: CanvasLayoutItem = {
    canvasId: params.canvasId,
    widgetId: params.widgetId,
    x: 120,
    y: 140,
    w: 440,
    h: 300,
    visible: true,
    zIndex: 2,
    pinned: false,
  };
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: params.widgetId,
        name: params.title,
        version: '1.0.0',
        author: 'test',
        renderer: params.kind === 'html' ? 'html-sandbox' : 'schema',
        topics: [],
        defaultSize: { w: 440, h: 300 },
        permissions: { network: [] },
        configSchema: {},
        sources: [],
        actions: [],
        artifact: {
          kind: params.kind,
          artifactId: params.artifactId,
          version: 1,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewHtml: params.viewHtml ?? null,
    },
    state: {
      widgetId: params.widgetId,
      state: params.state,
      updatedAt: 5000,
    },
    config: null,
    layout,
  };
}

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-ops-1',
    canvasId: 'ops',
    title: '发布排障会话',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/workspace/pulse-hub',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 100,
    y: 120,
    w: 400,
    h: 320,
    visible: true,
    zIndex: 3,
    pinned: false,
    status: 'done',
    lastError: null,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 6000,
    timeline: [],
    ...overrides,
  };
}

describe('Command Palette SQLite Content Search Frontend Integration (Issue #354)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces queries >= 2 chars by 180ms and drops stale out-of-order responses', async () => {
    vi.useFakeTimers();

    let resolveFirst!: (hits: WorkspaceSearchHit[]) => void;
    let resolveSecond!: (hits: WorkspaceSearchHit[]) => void;
    const calls: string[] = [];

    const searcher = vi.fn((q: string) => {
      calls.push(q);
      if (calls.length === 1) {
        return new Promise<WorkspaceSearchHit[]>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise<WorkspaceSearchHit[]>((resolve) => {
        resolveSecond = resolve;
      });
    });

    const received: Array<{ query: string; hits: WorkspaceSearchHit[] }> = [];
    const pendingStates: boolean[] = [];
    const controller = createWorkspaceContentSearchController({
      searcher,
      onResult: (hits, query) => received.push({ hits, query }),
      onPendingChange: (p) => pendingStates.push(p),
    });

    // < 2 chars never calls backend searcher
    controller.schedule('a');
    await vi.advanceTimersByTimeAsync(300);
    expect(searcher).not.toHaveBeenCalled();

    // First query >= 2 chars triggers after 180ms
    controller.schedule('0.02');
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS - 1);
    expect(searcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(['0.02']);

    // User types newer query before first response resolves
    controller.schedule('0.0274');
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS);
    expect(calls).toEqual(['0.02', '0.0274']);

    // Newer response resolves first
    const freshHit: WorkspaceSearchHit = {
      kind: 'artifact',
      targetId: 'com.pulsehub.artifact.report',
      canvasId: 'focus',
      canvasName: '专注雷达',
      title: '发布报告',
      artifactKind: 'markdown',
      snippet: '…延迟率 0.0274 达标…',
      matchRanges: [{ start: 5, end: 11 }],
      updatedAt: 5000,
    };
    resolveSecond([freshHit]);
    await Promise.resolve();
    await Promise.resolve();

    // Stale first response resolves AFTER newer response -> MUST be ignored
    const staleHit: WorkspaceSearchHit = {
      ...freshHit,
      targetId: 'com.pulsehub.artifact.stale',
      title: '过期结果',
    };
    resolveFirst([staleHit]);
    await Promise.resolve();
    await Promise.resolve();

    const nonEmpty = received.filter((r) => r.hits.length > 0);
    expect(nonEmpty).toHaveLength(1);
    expect(nonEmpty[0].query).toBe('0.0274');
    expect(nonEmpty[0].hits[0].targetId).toBe('com.pulsehub.artifact.report');
    expect(pendingStates[pendingStates.length - 1]).toBe(false);

    controller.dispose();
  });

  it('merges contentMatches below synchronous title groups, deduplicates top title hits, and renders <mark> + canvas badge without jargon', () => {
    const canvases = [
      makeCanvas('default', '默认画布', 0),
      makeCanvas('focus', '专注雷达', 1),
      makeCanvas('ops', '发布监控台', 2),
    ];

    const mdBundle = makeArtifactBundle({
      widgetId: 'com.pulsehub.artifact.latency-doc',
      artifactId: 'latency-doc',
      title: '灰度指标报告',
      kind: 'markdown',
      canvasId: 'focus',
      state: {
        title: '灰度指标报告',
        blocks: [{ type: 'markdown', content: '核心指标 P99 降至 0.0274，claim_token 验证通过。' }],
      },
    });
    const session = makeSession({
      sessionId: 'acp-ops-1',
      canvasId: 'ops',
      title: '网关排障对话',
      timeline: [
        {
          id: 'm1',
          kind: 'assistant',
          text: '检查发现 is_admin 与 claim_token 在旧版本存在竞态。',
          ts: 7000,
        },
        {
          id: 'm2',
          kind: 'tool',
          title: 'bash',
          status: 'done',
          detail: 'tool_only_noise_claim_token',
          ts: 7001,
        },
      ],
    });

    const localItems = buildCommandPaletteItems({
      canvases,
      activeCanvasId: 'default',
      bundles: [mdBundle],
      layoutsByCanvas: { focus: [mdBundle.layout!] },
      sessions: [session],
      activeThemeId: 'obsidian',
      acpDrawerOpen: false,
      unreadNotificationCount: 0,
      pendingHitlCount: 0,
      developerMode: false,
      locale: 'zh-CN',
    });

    // Query that does NOT match titles synchronously -> localResult empty, contentMatches populated
    const previewHits = searchPreviewWorkspaceContent({
      query: 'claim_token',
      canvases,
      bundles: [mdBundle],
      layoutsByCanvas: { focus: [mdBundle.layout!] },
      sessions: [session],
      locale: 'zh-CN',
    });
    expect(previewHits).toHaveLength(2);

    const contentItems = buildContentMatchItems(previewHits, {
      canvases,
      activeCanvasId: 'default',
      developerMode: false,
      locale: 'zh-CN',
    });

    const localOnly = searchCommandPalette(localItems, 'claim_token');
    expect(localOnly.flatItems).toHaveLength(0);

    const merged = mergeCommandPaletteContentMatches(localOnly, contentItems);
    expect(merged.sections.map((s) => s.group)).toEqual(['contentMatches']);
    expect(merged.flatItems).toHaveLength(2);
    expect(merged.flatItems[0].badge).toBe('发布监控台');
    expect(merged.flatItems[1].badge).toBe('专注雷达');

    // Deduplication check: when artifact is already in top `artifacts` section, omit duplicate in contentMatches
    const titleMatchedLocal = searchCommandPalette(localItems, '灰度指标报告');
    expect(titleMatchedLocal.flatItems.some((i) => i.group === 'artifacts')).toBe(true);
    const deduped = mergeCommandPaletteContentMatches(titleMatchedLocal, contentItems);
    expect(
      deduped.flatItems.some(
        (i) =>
          i.group === 'contentMatches' &&
          i.payload.kind === 'contentMatch' &&
          i.payload.hit.targetId === 'com.pulsehub.artifact.latency-doc',
      ),
    ).toBe(false);

    // SSR markup check in both zh-CN and en-US
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: locale, resolvedLocale: locale, onChangeLocalePreference: vi.fn() },
          React.createElement(CommandPaletteModal, {
            open: true,
            items: localItems,
            developerMode: false,
            contentItems,
            initialQuery: 'claim_token',
            onExecute: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(html).toContain('data-testid="command-palette-group-contentMatches"');
      expect(html).toContain('data-testid="command-palette-item-snippet"');
      expect(html).toContain('<mark class="command-palette-mark">claim_token</mark>');
      expect(html).toContain(locale === 'zh-CN' ? '正文与对话命中' : 'Content Matches');

      const visibleText = html.replace(/<[^>]+>/g, ' ');
      for (const jargon of BANNED_DEFAULT_UI_JARGON) {
        expect(visibleText).not.toContain(jargon);
      }
    }
  });
});
