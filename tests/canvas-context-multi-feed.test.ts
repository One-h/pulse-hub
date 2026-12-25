import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CanvasZone, WidgetBundle } from '@contracts';
import {
  buildMentionCandidates,
  candidateToContextChip,
  detectActiveMentionQuery,
  filterMentionCandidates,
  formatContextChipsDisplayPrefix,
  mergeContextChips,
  parseContextDragPayload,
  removeMentionToken,
  resolveZoneFeedMembers,
} from '@features/agent/composer/model/canvasContextChips';
import { AcpContextChipsStore } from '@features/agent/composer/model/acpContextChipsStore';
import {
  buildCanvasContextWirePrompt,
  packCanvasContextForPrompt,
} from '@features/agent/composer/model/canvasContextPacker';
import { AcpContextChipsBar } from '@features/agent/composer/components/AcpContextChipsBar';
import { AcpMentionMenu } from '@features/agent/composer/components/AcpMentionMenu';
import { AcpDrawer, agentHelpers } from '@features/agent';
import { stripInjectedAcpPromptContext } from '@features/agent/model/agentConfig';
import { CanvasZoneFrame } from '@features/canvas/components/CanvasZoneFrame';
import { I18nProvider, getDictionary } from '@shared/i18n';

function makeBundle(overrides: {
  id: string;
  name: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  allowAiRead?: boolean;
  manifestAllowAiRead?: boolean;
  pinned?: boolean;
  visible?: boolean;
  canvasId?: string;
  renderer?: 'schema' | 'canvas-worker' | 'html-sandbox' | 'svg';
  logicJs?: string;
  state?: Record<string, unknown>;
  config?: Record<string, unknown>;
  configSchema?: Record<string, unknown>;
  artifactKind?: 'markdown' | 'rich' | 'html' | 'pr' | 'graph';
  archivedAt?: number | null;
}): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: overrides.id,
        name: overrides.name,
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: overrides.renderer ?? 'schema',
        topics: ['test.topic'],
        defaultSize: { w: overrides.w ?? 260, h: overrides.h ?? 160 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        configSchema: overrides.configSchema,
        ...(overrides.manifestAllowAiRead !== undefined
          ? { allowAiRead: overrides.manifestAllowAiRead }
          : {}),
        ...(overrides.artifactKind
          ? {
              artifact: {
                kind: overrides.artifactKind,
                artifactId: `art-${overrides.id}`,
                version: 1,
                liveStatus: 'static',
                archivedAt: overrides.archivedAt ?? null,
              },
            }
          : {}),
      },
      logicJs: overrides.logicJs ?? '',
      viewJs: 'export function render() { return false; }',
    },
    allowAiRead: overrides.allowAiRead ?? true,
    layout: {
      canvasId: overrides.canvasId ?? 'default',
      widgetId: overrides.id,
      x: overrides.x ?? 100,
      y: overrides.y ?? 100,
      w: overrides.w ?? 260,
      h: overrides.h ?? 160,
      visible: overrides.visible ?? true,
      zIndex: 1,
      pinned: overrides.pinned ?? false,
    },
    state: overrides.state
      ? {
          widgetId: overrides.id,
          state: overrides.state,
          updatedAt: 1000,
        }
      : null,
    config: overrides.config
      ? {
          widgetId: overrides.id,
          config: overrides.config,
          updatedAt: 1000,
        }
      : null,
  };
}

function makeZone(overrides: Partial<CanvasZone> = {}): CanvasZone {
  return {
    id: 'zone-dev',
    canvasId: 'default',
    title: '研发冲刺区',
    color: 'blue',
    x: 40,
    y: 40,
    w: 720,
    h: 400,
    zIndex: 1,
    collapsed: false,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('Canvas context multi-feed (Issue #455)', () => {
  it('resolves zone feed members respecting allowAiRead, pinned, archived, and topmost zone overlap', () => {
    const lowerZone = makeZone({ id: 'zone-low', title: '底层分区', zIndex: 1 });
    const upperZone = makeZone({
      id: 'zone-high',
      title: '顶层分区',
      zIndex: 5,
      x: 340,
      y: 40,
      w: 420,
      h: 400,
    });
    const readable = makeBundle({ id: 'w-git', name: 'Git 状态', x: 80, y: 100, allowAiRead: true });
    const blocked = makeBundle({
      id: 'w-secret',
      name: '私密便签',
      x: 80,
      y: 280,
      allowAiRead: false,
    });
    const overlapped = makeBundle({
      id: 'w-art',
      name: '方案简报',
      x: 420,
      y: 120,
      artifactKind: 'markdown',
      allowAiRead: true,
    });
    const pinned = makeBundle({ id: 'w-pinned', name: '固定卡', x: 80, y: 100, pinned: true });
    const archived = makeBundle({
      id: 'w-arch',
      name: '已归档',
      x: 80,
      y: 100,
      artifactKind: 'markdown',
      archivedAt: 12345,
    });

    const lowRes = resolveZoneFeedMembers({
      zoneId: 'zone-low',
      zones: [lowerZone, upperZone],
      bundles: [readable, blocked, overlapped, pinned, archived],
      canvasId: 'default',
      locale: 'zh-CN',
    });
    expect(lowRes).not.toBeNull();
    expect(lowRes!.readableBundles.map((b) => b.package.manifest.id)).toEqual(['w-git']);
    expect(lowRes!.blockedNames).toEqual(['私密便签']);

    const highRes = resolveZoneFeedMembers({
      zoneId: 'zone-high',
      zones: [lowerZone, upperZone],
      bundles: [readable, blocked, overlapped, pinned, archived],
      canvasId: 'default',
      locale: 'zh-CN',
    });
    expect(highRes!.readableBundles.map((b) => b.package.manifest.id)).toEqual(['w-art']);
    expect(highRes!.readableChips[0]).toMatchObject({
      kind: 'artifact',
      id: 'w-art',
      sourceZoneId: 'zone-high',
    });
  });

  it('detects @mention tokens accurately, filters fuzzily, and removes selected tokens cleanly', () => {
    expect(detectActiveMentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(detectActiveMentionQuery('请查看 @pr', 7)).toEqual({ start: 4, end: 7, query: 'pr' });
    expect(detectActiveMentionQuery('（@研发', 4)).toEqual({ start: 1, end: 4, query: '研发' });
    expect(detectActiveMentionQuery('user@example.com', 16)).toBeNull();
    expect(detectActiveMentionQuery('@foo bar', 8)).toBeNull();

    const zone = makeZone({ id: 'z-1', title: '研发冲刺区' });
    const radar = makeBundle({ id: 'com.pulsehub.pulse-radar', name: 'Pulse Radar', x: 80, y: 80 });
    const scratch = makeBundle({
      id: 'com.pulsehub.quick-scratchpad',
      name: 'Private Notes',
      x: 380,
      y: 80,
      allowAiRead: false,
    });
    const candidates = buildMentionCandidates({
      canvasId: 'default',
      bundles: [radar, scratch],
      zones: [zone],
      locale: 'en-US',
    });

    const emptyFiltered = filterMentionCandidates(candidates, '');
    expect(emptyFiltered[0].kind).toBe('zone');
    expect(emptyFiltered[0].readableCount).toBe(1);
    expect(emptyFiltered[0].blockedCount).toBe(1);

    const fuzzy = filterMentionCandidates(candidates, 'pr');
    expect(fuzzy.map((c) => c.id)).toContain('com.pulsehub.pulse-radar');

    // Technical zone id ("zone-dev-sprint") must NOT falsely match "@pr"
    const sprintZone = makeZone({ id: 'zone-dev-sprint', title: '研发冲刺区' });
    const localizedRadar = makeBundle({
      id: 'com.pulsehub.pulse-radar',
      name: 'CPU 脉冲雷达',
      x: 80,
      y: 80,
    });
    const localizedCandidates = buildMentionCandidates({
      canvasId: 'default',
      bundles: [localizedRadar],
      zones: [sprintZone],
      locale: 'zh-CN',
    });
    const prMatches = filterMentionCandidates(localizedCandidates, 'pr');
    expect(prMatches.map((c) => c.id)).toEqual(['com.pulsehub.pulse-radar']);

    const blockedCandidate = candidates.find((c) => c.id === 'com.pulsehub.quick-scratchpad');
    expect(blockedCandidate?.blocked).toBe(true);

    const removed = removeMentionToken('请汇总 @pr 卡片状态', { start: 4, end: 7, query: 'pr' });
    expect(removed).toEqual({ nextText: '请汇总 卡片状态', nextCaret: 4 });
  });

  it('deduplicates context chips, enforces limit, tracks skipped blocked names, and parses drag payloads', () => {
    const store = new AcpContextChipsStore();
    const c1 = candidateToContextChip({
      key: 'widget:w1',
      kind: 'widget',
      id: 'w1',
      title: 'Card 1',
      blocked: false,
    });
    const c1Dup = { ...c1 };
    const merged = mergeContextChips([c1], [c1Dup], 2);
    expect(merged.addedCount).toBe(0);
    expect(merged.chips).toHaveLength(1);

    const many = Array.from({ length: 20 }, (_, i) => ({
      key: `widget:w-${i}`,
      kind: 'widget' as const,
      id: `w-${i}`,
      title: `Card ${i}`,
    }));
    const capped = store.addChips('s-1', many, 16);
    expect(capped).toEqual({ addedCount: 16, hitLimit: true, total: 16 });
    store.setSkippedNames('s-1', ['私密卡', '私密卡']);
    expect(store.getSkippedNames('s-1')).toEqual(['私密卡']);
    store.clearChips('s-1');
    expect(store.getChips('s-1')).toHaveLength(0);
    expect(store.getSkippedNames('s-1')).toHaveLength(0);

    expect(formatContextChipsDisplayPrefix([c1])).toBe('[@Card 1]');
    expect(parseContextDragPayload(JSON.stringify({ kind: 'zone', id: 'zone-1' }))).toEqual({
      kind: 'zone',
      id: 'zone-1',
    });
    expect(parseContextDragPayload('{"kind":"invalid","id":"x"}')).toBeNull();
    expect(parseContextDragPayload('not-json')).toBeNull();
  });

  it('packs context using toContext(), enforces live allowAiRead, redacts secrets, and truncates over budget', async () => {
    const zone = makeZone({ id: 'z-pack', title: '汇总区' });
    const git = makeBundle({
      id: 'w-git',
      name: 'Git 状态',
      x: 80,
      y: 100,
      logicJs: 'export function toContext(state) { return { branch: state.branch }; }',
      state: { branch: 'feat/455', hugeNoise: 'x'.repeat(5000) },
      config: { repoPath: '/repo', apiToken: 'TOP_SECRET_VALUE' },
      configSchema: {
        properties: {
          repoPath: { type: 'string' },
          apiToken: { type: 'string', format: 'secret' },
        },
      },
    });
    const secretCard = makeBundle({
      id: 'w-blocked',
      name: '私密卡',
      x: 360,
      y: 100,
      allowAiRead: false,
      state: { password: 'MUST_NOT_LEAK_PASSWORD' },
    });
    const mdArtifact = makeBundle({
      id: 'w-doc',
      name: '长篇报告',
      x: 80,
      y: 260,
      artifactKind: 'markdown',
      state: {
        blocks: [{ type: 'markdown', content: `# 报告\n${'A'.repeat(2000)}` }],
      },
    });
    const imgCard = makeBundle({
      id: 'w-img',
      name: '图片卡',
      x: 800,
      y: 100,
      state: { thumb: `data:image/png;base64,${'B'.repeat(400)}` },
    });

    const runToContext = vi.fn(
      async (
        _code: string,
        state: Record<string, unknown>,
        config: Record<string, unknown>,
      ) => {
        expect(config).not.toHaveProperty('apiToken');
        return {
          ok: true,
          hasToContext: true,
          context: { branch: state.branch, summary: 'clean' },
          durationMs: 2,
        };
      },
    );

    const packed = await packCanvasContextForPrompt({
      chips: [
        { key: 'zone:z-pack', kind: 'zone', id: 'z-pack', title: '汇总区' },
        // Deliberately include blocked card directly (simulating post-attach toggle off)
        { key: 'widget:w-blocked', kind: 'widget', id: 'w-blocked', title: '私密卡' },
        // Duplicate of w-git already inside zone
        { key: 'widget:w-git', kind: 'widget', id: 'w-git', title: 'Git 状态' },
        { key: 'widget:w-img', kind: 'widget', id: 'w-img', title: '图片卡' },
      ],
      canvasId: 'default',
      canvasName: '默认画布',
      bundles: [git, secretCard, mdArtifact, imgCard],
      zones: [zone],
      locale: 'zh-CN',
      runToContext,
      maxSingleCardChars: 500,
      maxTotalChars: 900,
    });

    expect(runToContext).toHaveBeenCalledTimes(1);
    const passedConfig = runToContext.mock.calls[0][2];
    expect(passedConfig).not.toHaveProperty('apiToken');

    expect(packed.cards.map((c) => c.widgetId)).toEqual(['w-git', 'w-doc', 'w-img']);
    expect(packed.skippedBlocked).toEqual([{ widgetId: 'w-blocked', title: '私密卡' }]);
    expect(packed.truncated).toBe(true);
    expect(packed.blockText).not.toContain('MUST_NOT_LEAK_PASSWORD');
    expect(packed.blockText).not.toContain('TOP_SECRET_VALUE');
    expect(packed.blockText).toContain('[inline data:image redacted]');
    expect(packed.blockText).toContain('…[truncated]');

    const wire = buildCanvasContextWirePrompt({
      instruction: '请汇总当前进度',
      contextBlock: packed.blockText,
      acpContext: {
        activeCanvasId: 'default',
        sessionId: 'acp-test',
        locale: 'zh-CN',
      },
    });
    expect(stripInjectedAcpPromptContext(wire)).toBe('请汇总当前进度');
  });

  it('keeps UI copy jargon-free, supports zh-CN and en-US, stays 0 FPS idle safe, and preserves layering', () => {
    const enDict = getDictionary('en-US');
    expect(JSON.stringify(enDict.contextFeed)).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enDict.zones.feedAgentBtnLabel).toBe('Send to AI');

    const jargonRe = /canvas_context|toContext|allowAiRead|widget_context_permissions|\bMCP\b|\bACP\b|canvas-worker|html-sandbox/;
    const chipsHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpContextChipsBar, {
          chips: [
            { key: 'widget:w1', kind: 'widget', id: 'w1', title: 'Git 状态' },
            {
              key: 'zone:z1',
              kind: 'zone',
              id: 'z1',
              title: '研发区',
              memberCount: 2,
              skippedBlockedCount: 1,
              skippedBlockedNames: ['私密便签'],
            },
          ],
          onRemoveChip: () => {},
          onClearAll: () => {},
        }),
      ),
    );
    expect(chipsHtml).toContain('Git 状态');
    expect(chipsHtml).toContain('研发区');
    expect(chipsHtml).toContain('私密便签');
    expect(chipsHtml).not.toMatch(jargonRe);

    const mentionHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpMentionMenu, {
          candidates: [
            {
              key: 'widget:w1',
              kind: 'widget',
              id: 'w1',
              title: 'Pulse Radar',
              blocked: false,
            },
            {
              key: 'widget:w2',
              kind: 'widget',
              id: 'w2',
              title: '私密便签',
              blocked: true,
            },
          ],
          activeIndex: 0,
          attachedKeys: new Set(['widget:w1']),
          onHoverIndex: () => {},
          onSelect: () => {},
        }),
      ),
    );
    expect(mentionHtml).toContain('data-testid="acp-mention-menu"');
    expect(mentionHtml).toContain('已引用');
    expect(mentionHtml).toContain('已屏蔽读取');
    expect(mentionHtml).not.toMatch(jargonRe);

    const zoneHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(CanvasZoneFrame, {
          zone: makeZone(),
          memberCards: [
            {
              id: 'w1',
              kind: 'widget',
              layout: {
                canvasId: 'default',
                widgetId: 'w1',
                x: 80,
                y: 80,
                w: 200,
                h: 120,
                visible: true,
                zIndex: 1,
              },
              box: { x: 80, y: 80, width: 200, height: 150 },
              pinned: false,
            },
          ],
          zoomLod: 'detail',
          spaceHeld: false,
          isEdgeAdapted: false,
          liveViewportRef: { current: { offsetX: 0, offsetY: 0, scale: 1 } },
          cardFrameRefs: { current: new Map() },
          onDragCommit: () => {},
          onResizeCommit: () => {},
          onRenameZone: () => {},
          onSetZoneColor: () => {},
          onArrangeZone: () => {},
          onFeedZoneToAgent: () => {},
          onFeedZoneDragStart: () => {},
          onToggleCollapse: () => {},
          onDeleteZone: () => {},
          onDiveInZone: () => {},
        }),
      ),
    );
    expect(zoneHtml).toContain('data-testid="zone-feed-agent-btn"');
    expect(zoneHtml).toContain('交给助手');
    expect(zoneHtml).toContain('draggable="true"');

    // Existing single-target drawer test compatibility
    const drawerHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
          targetWidget: { widgetId: 'w1', name: 'Pulse Radar', renderer: 'canvas-worker' },
          onClearTarget: () => {},
          onChangeAgentPref: () => {},
          onOpenSettings: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(drawerHtml).toContain('data-testid="acp-target-banner"');
    expect(agentHelpers.acpContextChipsStore).toBeDefined();

    // 0 FPS idle CSS check
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/composer/components/acp-context-feed.css'),
      'utf8',
    );
    expect(css).not.toMatch(/\banimation\s*:|@keyframes/);

    // Layering check: L0 CanvasZoneFrame does not reference @features/agent
    const zoneSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/CanvasZoneFrame.tsx'),
      'utf8',
    );
    expect(zoneSrc).not.toContain('@features/agent');
  });
});
