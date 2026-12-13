import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCommandPaletteItems,
  COMMAND_PALETTE_EMPTY_GROUP_ORDER,
  COMMAND_PALETTE_SEARCH_GROUP_ORDER,
  fuzzyScoreText,
  getCommandPaletteShortcutHint,
  isCommandPaletteShortcut,
  scoreCommandPaletteItem,
  searchCommandPalette,
  shouldTriggerCommandPaletteShortcut,
  type CommandPaletteBuildInput,
} from '../src/canvas-runtime/commandPalette';
import { CommandPaletteModal } from '../src/components/CommandPaletteModal';
import type { AcpSessionCardRecord, CanvasInfo, CanvasLayoutItem } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { deriveNextNewCanvasName } from '../src/hooks/useCommandPalette';
import { I18nProvider } from '@shared/i18n';

const BANNED_DEFAULT_UI_JARGON = [
  'ACP',
  'MCP',
  'HITL',
  'com.pulsehub.',
  'canvas-worker',
  'html-sandbox',
  'iframe sandbox',
  '--ph-',
  'CSS Variables',
  'postMessage',
  '0 FPS',
  'http_poll',
  'local_command',
  'SchemaCard',
  'AES-256-GCM',
];

function makeCanvas(id: string, name: string, sortOrder: number): CanvasInfo {
  return { id, name, sortOrder };
}

function makeWidgetBundle(params: {
  id: string;
  name: string;
  renderer?: 'canvas-worker' | 'schema' | 'svg' | 'html-sandbox';
  canvasId?: string;
  x?: number;
  y?: number;
  artifact?: {
    kind: 'graph' | 'pr' | 'markdown' | 'html' | 'rich';
    artifactId: string;
    summary?: string;
  };
}): WidgetBundleDto {
  const layout: CanvasLayoutItem | null = params.canvasId
    ? {
        canvasId: params.canvasId,
        widgetId: params.id,
        x: params.x ?? 80,
        y: params.y ?? 100,
        w: 360,
        h: 220,
        visible: true,
        zIndex: 1,
        pinned: false,
      }
    : null;
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: params.id,
        name: params.name,
        version: '1.0.0',
        author: 'test',
        renderer: params.renderer ?? 'schema',
        topics: ['system.pulse'],
        defaultSize: { w: 360, h: 220 },
        permissions: { network: [] },
        configSchema: {},
        sources: [],
        actions: [],
        artifact: params.artifact
          ? {
              kind: params.artifact.kind,
              artifactId: params.artifact.artifactId,
              version: 1,
            }
          : undefined,
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    },
    state: params.artifact?.summary
      ? {
          widgetId: params.id,
          state: { title: params.name, summary: params.artifact.summary },
          updatedAt: 2000,
        }
      : null,
    config: null,
    layout,
  };
}

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-1',
    canvasId: 'default',
    title: 'Pulse Hub 架构排查',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/Users/dev/workspace/pulse-hub',
    remoteSessionId: null,
    model: 'claude-sonnet-4-5',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 80,
    y: 120,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 4,
    pinned: false,
    status: 'running',
    lastError: null,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 5000,
    ...overrides,
  };
}

function makeBuildInput(
  overrides: Partial<CommandPaletteBuildInput> = {},
): CommandPaletteBuildInput {
  const canvases = [
    makeCanvas('default', '默认画布', 0),
    makeCanvas('focus', '专注雷达', 1),
    makeCanvas('ops', '发布监控台', 2),
  ];

  const radarBundle = makeWidgetBundle({
    id: 'com.pulsehub.pulse-radar',
    name: 'Pulse Radar',
    renderer: 'canvas-worker',
    canvasId: 'default',
    x: 60,
    y: 80,
  });
  const metricsBundle = makeWidgetBundle({
    id: 'com.pulsehub.service-metrics',
    name: '服务监控指标',
    renderer: 'schema',
  });
  const graphArtifact = makeWidgetBundle({
    id: 'com.pulsehub.artifact.issue-224-graph',
    name: '命令面板开发图谱',
    renderer: 'schema',
    artifact: {
      kind: 'graph',
      artifactId: 'issue-224-graph',
      summary: '追踪检索、交互与验收节点',
    },
  });
  const prArtifact = makeWidgetBundle({
    id: 'com.pulsehub.artifact.pr-224',
    name: 'PR #224 命令面板实现',
    renderer: 'schema',
    canvasId: 'default',
    x: 520,
    y: 120,
    artifact: {
      kind: 'pr',
      artifactId: 'pr-224',
      summary: '全局 Cmd+K 命令面板',
    },
  });

  const layoutsByCanvas: Record<string, CanvasLayoutItem[]> = {
    default: [radarBundle.layout!, prArtifact.layout!],
    focus: [
      {
        canvasId: 'focus',
        widgetId: metricsBundle.package.manifest.id,
        x: 100,
        y: 140,
        w: 360,
        h: 220,
        visible: true,
        zIndex: 2,
      },
      {
        canvasId: 'focus',
        widgetId: graphArtifact.package.manifest.id,
        x: 560,
        y: 160,
        w: 520,
        h: 360,
        visible: true,
        zIndex: 3,
      },
    ],
  };

  const sessions = [
    makeSession({
      sessionId: 'acp-running',
      canvasId: 'default',
      title: '支付链路延迟分析',
      engine: 'claude',
      cwd: '/Users/dev/repos/payment-gateway',
      status: 'running',
      updatedAt: 9000,
    }),
    makeSession({
      sessionId: 'acp-waiting-cross',
      canvasId: 'focus',
      title: 'CI 缓存命中率优化',
      engine: 'codex',
      cwd: '/Users/dev/repos/pulse-hub',
      status: 'waiting',
      updatedAt: 8000,
    }),
    makeSession({
      sessionId: 'acp-archived-old',
      canvasId: 'ops',
      title: '历史故障复盘笔记',
      engine: 'claude',
      cwd: '/Users/dev/repos/incident-archive',
      status: 'done',
      visible: false,
      archived: true,
      archivedAt: 4000,
      updatedAt: 4000,
    }),
  ];

  return {
    canvases,
    activeCanvasId: 'default',
    bundles: [radarBundle, metricsBundle, graphArtifact, prArtifact],
    layoutsByCanvas,
    sessions,
    activeThemeId: 'obsidian',
    acpDrawerOpen: false,
    unreadNotificationCount: 2,
    pendingHitlCount: 1,
    developerMode: false,
    locale: 'zh-CN',
    isMac: true,
    ...overrides,
  };
}

describe('Issue #224: Command Palette pure search, scoring, shortcuts & developer-mode copy', () => {
  it('detects Cmd+K / Ctrl+K shortcuts and handles input focus & modal conflicts sensibly', () => {
    const cmdK = {
      key: 'k',
      code: 'KeyK',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    const ctrlK = {
      key: 'K',
      code: 'KeyK',
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
    };

    expect(isCommandPaletteShortcut(cmdK)).toBe(true);
    expect(isCommandPaletteShortcut(ctrlK)).toBe(true);
    expect(isCommandPaletteShortcut({ ...cmdK, shiftKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ ...cmdK, altKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ ...cmdK, isComposing: true })).toBe(false);

    expect(getCommandPaletteShortcutHint(true)).toBe('⌘K');
    expect(getCommandPaletteShortcutHint(false)).toBe('Ctrl K');

    const inputEl = { tagName: 'INPUT' };
    // Always toggle closed when palette is already open even if focus is inside its search input
    expect(
      shouldTriggerCommandPaletteShortcut(cmdK, {
        target: inputEl,
        activeElement: inputEl,
        isPaletteOpen: true,
        isMac: true,
      }),
    ).toBe(true);

    // Block when a confirmation modal is open
    expect(
      shouldTriggerCommandPaletteShortcut(cmdK, {
        target: null,
        activeElement: null,
        isPaletteOpen: false,
        isMac: true,
        hasBlockingConfirmModal: true,
      }),
    ).toBe(false);

    // Preserve native macOS Ctrl+K (kill line) inside text inputs
    expect(
      shouldTriggerCommandPaletteShortcut(ctrlK, {
        target: inputEl,
        activeElement: inputEl,
        isPaletteOpen: false,
        isMac: true,
      }),
    ).toBe(false);

    // Allow Ctrl+K on Windows/Linux outside other modals
    expect(
      shouldTriggerCommandPaletteShortcut(ctrlK, {
        target: inputEl,
        activeElement: inputEl,
        isPaletteOpen: false,
        isMac: false,
        hasOtherModalOpen: false,
      }),
    ).toBe(true);

    // Avoid hijacking typing inside another modal dialog (e.g. Settings / Config form)
    expect(
      shouldTriggerCommandPaletteShortcut(cmdK, {
        target: inputEl,
        activeElement: inputEl,
        isPaletteOpen: false,
        isMac: true,
        hasOtherModalOpen: true,
      }),
    ).toBe(false);
  });

  it('ranks exact, prefix, word-boundary, substring, and subsequence fuzzy matches deterministically', () => {
    const exact = fuzzyScoreText('pulse', 'Pulse');
    const prefix = fuzzyScoreText('pulse', 'Pulse Radar');
    const boundary = fuzzyScoreText('radar', 'Pulse Radar');
    const midSubstring = fuzzyScoreText('ada', 'Pulse Radar');
    const subsequence = fuzzyScoreText('prd', 'Pulse Radar');
    const miss = fuzzyScoreText('xyz', 'Pulse Radar');

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(boundary);
    expect(boundary).toBeGreaterThan(midSubstring);
    expect(midSubstring).toBeGreaterThan(subsequence);
    expect(subsequence).toBeGreaterThan(0);
    expect(miss).toBe(0);

    // Multi-token AND query scoring
    const item = {
      title: '一键整理 · 网格布局',
      subtitle: '按整齐行列重新排布当前画布卡片',
      keywords: ['arrange', 'grid', 'wangge', 'zhengli'],
      techKeywords: ['auto-layout'],
    };
    expect(scoreCommandPaletteItem(['网格', '整理'], item)).toBeGreaterThan(0);
    expect(scoreCommandPaletteItem(['grid', 'zhengli'], item)).toBeGreaterThan(0);
    expect(scoreCommandPaletteItem(['grid', '不存在'], item)).toBe(0);
  });

  it('shows curated high-frequency actions and current-canvas active items when query is empty', () => {
    const items = buildCommandPaletteItems(makeBuildInput());
    const emptyResult = searchCommandPalette(items, '');

    // Empty state uses curated group order starting with quick actions
    expect(emptyResult.sections.map((s) => s.group)).toEqual([...COMMAND_PALETTE_EMPTY_GROUP_ORDER]);

    const actionIds =
      emptyResult.sections
        .find((s) => s.group === 'actions')
        ?.items.map((item) => item.payload.kind === 'action' && item.payload.actionId) ?? [];
    expect(actionIds).toContain('fit-to-view');
    expect(actionIds).toContain('reset-viewport');
    expect(actionIds).toContain('auto-layout-grid');
    expect(actionIds).toContain('new-acp-session');

    // Empty state surfaces current-canvas active session & hides archived session clutter
    const sessionIds =
      emptyResult.sections.find((s) => s.group === 'sessions')?.items.map((i) => i.id) ?? [];
    expect(sessionIds).toContain('session:acp-running');
    expect(sessionIds).not.toContain('session:acp-archived-old');

    // Empty state surfaces current-canvas artifact & widget only
    const widgetIds =
      emptyResult.sections.find((s) => s.group === 'widgets')?.items.map((i) => i.id) ?? [];
    expect(widgetIds).toContain('widget:com.pulsehub.pulse-radar:default');
    expect(widgetIds).not.toContain('widget:com.pulsehub.service-metrics:focus');
  });

  it('searches across all 5 groups with canonical ordering, cross-canvas items, archived sessions, cwd, status & artifact kinds', () => {
    const items = buildCommandPaletteItems(makeBuildInput());

    // 1. Search by cwd folder name finds cross-canvas active session & archived session
    const gatewayHit = searchCommandPalette(items, 'payment-gateway');
    expect(gatewayHit.flatItems.map((i) => i.id)).toContain('session:acp-running');

    const archivedHit = searchCommandPalette(items, 'incident-archive');
    expect(archivedHit.flatItems[0]?.id).toBe('session:acp-archived-old');
    expect(archivedHit.flatItems[0]?.payload).toMatchObject({
      kind: 'session',
      sessionId: 'acp-archived-old',
      archived: true,
    });

    // 2. Search by status keyword (`waiting`) finds waiting cross-canvas session
    const waitingHit = searchCommandPalette(items, 'waiting');
    expect(waitingHit.flatItems.map((i) => i.id)).toContain('session:acp-waiting-cross');

    // 3. Search by artifact kind (`graph` / `过程图谱`) finds cross-canvas Living Graph
    const graphHit = searchCommandPalette(items, 'graph');
    expect(graphHit.flatItems.map((i) => i.id)).toContain(
      'artifact:com.pulsehub.artifact.issue-224-graph:focus',
    );

    // 4. Search cross-canvas widget by Chinese title or widgetId
    const metricsByName = searchCommandPalette(items, '服务监控');
    expect(metricsByName.flatItems.map((i) => i.id)).toContain(
      'widget:com.pulsehub.service-metrics:focus',
    );
    const metricsById = searchCommandPalette(items, 'service-metrics');
    expect(metricsById.flatItems.map((i) => i.id)).toContain(
      'widget:com.pulsehub.service-metrics:focus',
    );

    // 5. Search quick actions (settings tabs, layout modes, theme, notifications, inbox)
    expect(searchCommandPalette(items, '通知规则').flatItems[0]?.id).toBe(
      'action:open-settings-notifications',
    );
    expect(searchCommandPalette(items, '瀑布流').flatItems[0]?.id).toBe(
      'action:auto-layout-masonry',
    );
    expect(searchCommandPalette(items, 'Paper').flatItems[0]?.id).toBe('action:select-theme:paper');
    expect(searchCommandPalette(items, '收件箱').flatItems[0]?.id).toBe('action:open-hitl-inbox');

    // 6. Broad query matching multiple groups maintains canonical 5-group order
    const multiGroup = searchCommandPalette(items, 'focus');
    const groups = multiGroup.sections.map((s) => s.group);
    const orderedSubset = COMMAND_PALETTE_SEARCH_GROUP_ORDER.filter((g) => groups.includes(g));
    expect(groups).toEqual(orderedSubset);
    expect(groups.length).toBeGreaterThanOrEqual(2);
  });

  it('strictly obeys UI Copy Guidelines (zero internal jargon in default mode; dev metadata gated behind developerMode)', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const defaultItems = buildCommandPaletteItems(
        makeBuildInput({ developerMode: false, locale }),
      );
      const defaultHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: locale, resolvedLocale: locale, onChangeLocalePreference: vi.fn() },
          React.createElement(CommandPaletteModal, {
            open: true,
            items: defaultItems,
            developerMode: false,
            onExecute: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );

      // Extract visible text content (strip HTML tags/attributes)
      const visibleText = defaultHtml.replace(/<[^>]+>/g, ' ');
      for (const jargon of BANNED_DEFAULT_UI_JARGON) {
        expect(visibleText, `Default ${locale} UI must not expose "${jargon}"`).not.toContain(
          jargon,
        );
      }
      expect(defaultHtml).not.toContain('data-testid="command-palette-item-dev-meta"');

      // Developer mode reveals technical metadata (widget IDs, engine labels, renderer slugs)
      const devItems = buildCommandPaletteItems(makeBuildInput({ developerMode: true, locale }));
      const devHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: locale, resolvedLocale: locale, onChangeLocalePreference: vi.fn() },
          React.createElement(CommandPaletteModal, {
            open: true,
            items: devItems,
            developerMode: true,
            onExecute: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(devHtml).toContain('data-testid="command-palette-item-dev-meta"');
      expect(devHtml).toContain('com.pulsehub.pulse-radar');
      expect(devHtml).toContain('canvas-worker');
    }
  });

  it('derives deduplicated sequential names when creating a new canvas from Quick Actions', () => {
    const existing = [
      makeCanvas('default', '默认画布', 0),
      makeCanvas('c2', '画布 2', 1),
      makeCanvas('c3', '画布 3', 2),
    ];
    expect(deriveNextNewCanvasName(existing, 'zh-CN')).toBe('画布 4');
    expect(deriveNextNewCanvasName([makeCanvas('default', 'Default', 0)], 'en-US')).toBe('Canvas 2');
  });
});
