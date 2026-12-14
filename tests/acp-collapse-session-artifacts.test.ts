import { describe, expect, it } from 'vitest';
import { deriveAcpLineageGraph } from '@features/agent/lineage/model/acpLineage';
import {
  buildSessionArtifactsVisibilityPatch,
  deriveSessionArtifactsCollapseMap,
  deriveSessionArtifactsCollapseState,
} from '@features/artifacts/model/artifactDeliverables';
import { computeDescriptorAutoLayout } from '../src/features/canvas/engine/AutoLayout';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
} from '@features/search';
import { collectMinimapCards } from '../src/features/canvas/engine/minimapGeometry';
import type { AcpSessionCardRecord, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { getDictionary } from '@shared/i18n';

function makeSession(
  overrides: Partial<AcpSessionCardRecord> & { sessionId: string },
): AcpSessionCardRecord {
  return {
    canvasId: 'default',
    title: 'Research Session',
    engine: 'claude',
    cwd: '/workspace/pulse-hub',
    x: 60,
    y: 90,
    w: 400,
    h: 300,
    visible: true,
    archived: false,
    zIndex: 1,
    status: 'done',
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeArtifactBundle(opts: {
  id: string;
  name: string;
  sourceSessionId: string;
  kind?: 'graph' | 'pr' | 'markdown' | 'rich' | 'html';
  archivedAt?: number | null;
  layout?: Partial<CanvasLayoutItem> | null;
}): WidgetBundle {
  const kind = opts.kind ?? 'markdown';
  const layout: CanvasLayoutItem | null =
    opts.layout === null
      ? null
      : {
          canvasId: 'default',
          widgetId: opts.id,
          x: 520,
          y: 100,
          w: 400,
          h: 260,
          visible: true,
          zIndex: 2,
          pinned: false,
          ...opts.layout,
        };
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: opts.id,
        name: opts.name,
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: layout?.w ?? 400, h: layout?.h ?? 260 },
        permissions: { network: [], commands: [] },
        sources: [],
        actions: [],
        configSchema: {},
        artifact: {
          kind,
          artifactId: opts.id.replace('com.pulsehub.artifact.', ''),
          sourceSessionId: opts.sourceSessionId,
          version: 1,
          archivedAt: opts.archivedAt ?? null,
          archivedFromCanvasId: opts.archivedAt ? 'default' : null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
      viewJs: '',
      viewHtml: null,
    },
    state: {
      widgetId: opts.id,
      state: { title: opts.name, summary: 'Artifact summary' },
      updatedAt: 2000,
    },
    layout,
    config: null,
    allowAiRead: true,
  };
}

describe('Issue #248: ACP Session Linked Artifacts Collapse & Expand Helpers', () => {
  it('derives empty, all-visible, all-collapsed, and partially-visible states while excluding archived and off-canvas cards', () => {
    const emptyState = deriveSessionArtifactsCollapseState([], 'acp-1', 'default');
    expect(emptyState).toEqual({
      totalCount: 0,
      visibleCount: 0,
      collapsedCount: 0,
      allCollapsed: false,
      partiallyVisible: false,
      nextVisible: null,
    });

    const a1 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a1',
      name: 'Graph 1',
      kind: 'graph',
      sourceSessionId: 'acp-1',
      layout: { x: 520, y: 100, w: 420, h: 280, visible: true, zIndex: 2 },
    });
    const a2 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a2',
      name: 'PR 1',
      kind: 'pr',
      sourceSessionId: 'acp-1',
      layout: { x: 980, y: 120, w: 360, h: 240, visible: true, zIndex: 5, pinned: true },
    });
    const archivedSameSession = makeArtifactBundle({
      id: 'com.pulsehub.artifact.archived',
      name: 'Archived Doc',
      sourceSessionId: 'acp-1',
      archivedAt: 1700000000000,
      layout: { visible: false },
    });
    const otherCanvasSameSession = makeArtifactBundle({
      id: 'com.pulsehub.artifact.other-canvas',
      name: 'Other Canvas Doc',
      sourceSessionId: 'acp-1',
      layout: { canvasId: 'release', visible: true },
    });
    const unplacedSameSession = makeArtifactBundle({
      id: 'com.pulsehub.artifact.unplaced',
      name: 'Removed From Canvas',
      sourceSessionId: 'acp-1',
      layout: null,
    });
    const otherSession = makeArtifactBundle({
      id: 'com.pulsehub.artifact.other-session',
      name: 'Other Session Card',
      sourceSessionId: 'acp-2',
      layout: { visible: true },
    });

    const allBundles = [
      a1,
      a2,
      archivedSameSession,
      otherCanvasSameSession,
      unplacedSameSession,
      otherSession,
    ];

    // All visible on default canvas (only a1 & a2 count)
    expect(deriveSessionArtifactsCollapseState(allBundles, 'acp-1', 'default')).toEqual({
      totalCount: 2,
      visibleCount: 2,
      collapsedCount: 0,
      allCollapsed: false,
      partiallyVisible: false,
      nextVisible: false,
    });

    // Partially visible (a1 collapsed, a2 still visible — e.g. newly delivered while collapsed)
    const partialBundles = allBundles.map((b) =>
      b.package.manifest.id === a1.package.manifest.id && b.layout
        ? { ...b, layout: { ...b.layout, visible: false } }
        : b,
    );
    expect(deriveSessionArtifactsCollapseState(partialBundles, 'acp-1', 'default')).toEqual({
      totalCount: 2,
      visibleCount: 1,
      collapsedCount: 1,
      allCollapsed: false,
      partiallyVisible: true,
      nextVisible: false,
    });

    // All collapsed
    const collapsedBundles = allBundles.map((b) =>
      (b.package.manifest.id === a1.package.manifest.id ||
        b.package.manifest.id === a2.package.manifest.id) &&
      b.layout
        ? { ...b, layout: { ...b.layout, visible: false } }
        : b,
    );
    expect(deriveSessionArtifactsCollapseState(collapsedBundles, 'acp-1', 'default')).toEqual({
      totalCount: 2,
      visibleCount: 0,
      collapsedCount: 2,
      allCollapsed: true,
      partiallyVisible: false,
      nextVisible: true,
    });

    // Single-pass map matches per-session derivation
    const map = deriveSessionArtifactsCollapseMap(
      collapsedBundles,
      [makeSession({ sessionId: 'acp-1' }), makeSession({ sessionId: 'acp-2' }), makeSession({ sessionId: 'acp-3' })],
      'default',
    );
    expect(map.get('acp-1')?.allCollapsed).toBe(true);
    expect(map.get('acp-2')).toEqual({
      totalCount: 1,
      visibleCount: 1,
      collapsedCount: 0,
      allCollapsed: false,
      partiallyVisible: false,
      nextVisible: false,
    });
    expect(map.has('acp-3')).toBe(false);
  });

  it('builds batch layout visibility patches preserving exact coordinates, size, zIndex, pinned state, and ignoring archived cards', () => {
    const a1 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a1',
      name: 'Graph',
      kind: 'graph',
      sourceSessionId: 'acp-1',
      layout: { x: 523, y: 117, w: 432, h: 288, visible: true, zIndex: 4, pinned: false },
    });
    const a2 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a2',
      name: 'Pinned PR',
      kind: 'pr',
      sourceSessionId: 'acp-1',
      layout: { x: 840, y: 96, w: 380, h: 245, visible: true, zIndex: 12, pinned: true },
    });
    const archived = makeArtifactBundle({
      id: 'com.pulsehub.artifact.archived',
      name: 'Old Archived',
      sourceSessionId: 'acp-1',
      archivedAt: 1700000001234,
      layout: { x: 300, y: 300, w: 320, h: 200, visible: false, zIndex: 1, pinned: false },
    });

    const bundles = [a1, a2, archived];

    // 1. Toggle from all-visible -> collapse all non-archived
    const collapsePatch = buildSessionArtifactsVisibilityPatch(bundles, 'acp-1', 'default');
    expect(collapsePatch.targetVisible).toBe(false);
    expect(collapsePatch.affectedWidgetIds).toEqual([
      'com.pulsehub.artifact.a1',
      'com.pulsehub.artifact.a2',
    ]);
    expect(collapsePatch.items).toEqual([
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.a1',
        x: 523,
        y: 117,
        w: 432,
        h: 288,
        visible: false,
        zIndex: 4,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.a2',
        x: 840,
        y: 96,
        w: 380,
        h: 245,
        visible: false,
        zIndex: 12,
        pinned: true,
      },
    ]);

    // Apply collapse patch to bundles
    const collapsedBundles = bundles.map((b) => {
      const updated = collapsePatch.items.find((i) => i.widgetId === b.package.manifest.id);
      return updated ? { ...b, layout: updated } : b;
    });
    // archivedAt untouched on all cards
    expect(collapsedBundles[0].package.manifest.artifact?.archivedAt).toBeNull();
    expect(collapsedBundles[1].package.manifest.artifact?.archivedAt).toBeNull();
    expect(collapsedBundles[2].package.manifest.artifact?.archivedAt).toBe(1700000001234);

    // 2. New card arrives while collapsed -> partial state (1/3 visible)
    const a3 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a3',
      name: 'New Report',
      kind: 'rich',
      sourceSessionId: 'acp-1',
      layout: { x: 1000, y: 400, w: 360, h: 220, visible: true, zIndex: 15, pinned: false },
    });
    const partialBundles = [...collapsedBundles, a3];
    const partialCollapsePatch = buildSessionArtifactsVisibilityPatch(
      partialBundles,
      'acp-1',
      'default',
    );
    expect(partialCollapsePatch.targetVisible).toBe(false);
    // Only emits the newly visible card (already-hidden ones don't need redundant writes)
    expect(partialCollapsePatch.affectedWidgetIds).toEqual(['com.pulsehub.artifact.a3']);

    // Apply partial collapse -> now all 3 are hidden
    const allCollapsedBundles = partialBundles.map((b) => {
      const updated = partialCollapsePatch.items.find((i) => i.widgetId === b.package.manifest.id);
      return updated ? { ...b, layout: updated } : b;
    });

    // 3. Toggle from all-collapsed -> expand all 3 non-archived (still excluding archived!)
    const expandPatch = buildSessionArtifactsVisibilityPatch(allCollapsedBundles, 'acp-1', 'default');
    expect(expandPatch.targetVisible).toBe(true);
    expect(expandPatch.affectedWidgetIds).toEqual([
      'com.pulsehub.artifact.a1',
      'com.pulsehub.artifact.a2',
      'com.pulsehub.artifact.a3',
    ]);
    expect(expandPatch.items.find((i) => i.widgetId === 'com.pulsehub.artifact.a2')?.pinned).toBe(true);
    expect(expandPatch.items.some((i) => i.widgetId === 'com.pulsehub.artifact.archived')).toBe(false);
  });

  it('keeps lineage edges, minimap projection, and AutoLayout consistent when artifacts are collapsed and expanded', () => {
    const session = makeSession({ sessionId: 'acp-1' });
    const a1 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a1',
      name: 'Graph',
      kind: 'graph',
      sourceSessionId: 'acp-1',
      layout: { x: 520, y: 100, w: 420, h: 280, visible: true, zIndex: 2 },
    });
    const a2 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a2',
      name: 'Report',
      kind: 'rich',
      sourceSessionId: 'acp-1',
      layout: { x: 980, y: 100, w: 360, h: 240, visible: true, zIndex: 3 },
    });

    registerWorkspaceCardKinds();
    const visibleBundles = [a1, a2];
    expect(deriveAcpLineageGraph([session], 'default', visibleBundles).edges).toHaveLength(2);
    expect(
      collectMinimapCards({
        canvasId: 'default',
        cards: resolveCardDescriptors([...visibleBundles, session], { canvasId: 'default' }),
      }).filter((c) => c.kind === 'artifact'),
    ).toHaveLength(2);

    // Collapse both
    const patch = buildSessionArtifactsVisibilityPatch(visibleBundles, 'acp-1', 'default', false);
    const collapsedBundles = visibleBundles.map((b) => ({
      ...b,
      layout: patch.items.find((i) => i.widgetId === b.package.manifest.id) ?? b.layout,
    }));

    expect(deriveAcpLineageGraph([session], 'default', collapsedBundles).edges).toHaveLength(0);
    expect(
      collectMinimapCards({
        canvasId: 'default',
        cards: resolveCardDescriptors([...collapsedBundles, session], { canvasId: 'default' }),
      }).filter((c) => c.kind === 'artifact'),
    ).toHaveLength(0);

    const collapsedDescriptors = resolveCardDescriptors([...collapsedBundles, session], {
      canvasId: 'default',
    });
    const autoLayout = computeDescriptorAutoLayout(collapsedDescriptors, 'grid', 2, 'default');
    expect([...(autoLayout.byKind.widget ?? []), ...(autoLayout.byKind.artifact ?? [])]).toHaveLength(0);
    expect(autoLayout.byKind.acp ?? []).toHaveLength(1);
  });

  it('keeps collapsed artifacts searchable in Cmd+K with saved layout metadata and distinct from archived artifacts', () => {
    const collapsedOnActive = makeArtifactBundle({
      id: 'com.pulsehub.artifact.collapsed-graph',
      name: '架构重构过程图谱',
      kind: 'graph',
      sourceSessionId: 'acp-1',
      layout: { canvasId: 'default', x: 640, y: 140, w: 440, h: 280, visible: false, zIndex: 3 },
    });
    const collapsedOnOther = makeArtifactBundle({
      id: 'com.pulsehub.artifact.collapsed-pr',
      name: '跨画布收起 PR 卡',
      kind: 'pr',
      sourceSessionId: 'acp-1',
      layout: null,
    });
    const archivedArtifact = makeArtifactBundle({
      id: 'com.pulsehub.artifact.archived-doc',
      name: '已归档复盘文档',
      kind: 'markdown',
      sourceSessionId: 'acp-1',
      archivedAt: 1700000005000,
      layout: { canvasId: 'default', visible: false },
    });

    const items = buildCommandPaletteItems({
      canvases: [
        { id: 'default', name: '默认画布', sortOrder: 0 },
        { id: 'release', name: '发布值班室', sortOrder: 1 },
      ],
      activeCanvasId: 'default',
      bundles: [collapsedOnActive, collapsedOnOther, archivedArtifact],
      layoutsByCanvas: {
        default: [collapsedOnActive.layout!, archivedArtifact.layout!],
        release: [
          {
            canvasId: 'release',
            widgetId: 'com.pulsehub.artifact.collapsed-pr',
            x: 520,
            y: 110,
            w: 380,
            h: 240,
            visible: false,
            zIndex: 2,
          },
        ],
      },
      sessions: [makeSession({ sessionId: 'acp-1' })],
      activeThemeId: 'obsidian',
      acpDrawerOpen: false,
      unreadNotificationCount: 0,
      pendingHitlCount: 0,
      developerMode: false,
      locale: 'zh-CN',
    });

    const activeHit = searchCommandPalette(items, '架构重构过程图谱').flatItems.find(
      (it) => it.id === 'artifact:com.pulsehub.artifact.collapsed-graph:default',
    );
    expect(activeHit).toBeDefined();
    expect(activeHit?.badge).toBe('已收起');
    expect(activeHit?.payload.kind).toBe('artifact');
    if (activeHit?.payload.kind === 'artifact') {
      expect(activeHit.payload.collapsed).toBe(true);
      expect(activeHit.payload.archived).toBeUndefined();
      expect(activeHit.payload.layout?.x).toBe(640);
      expect(activeHit.payload.layout?.visible).toBe(false);
    }

    const crossHit = searchCommandPalette(items, '跨画布收起').flatItems.find(
      (it) => it.id === 'artifact:com.pulsehub.artifact.collapsed-pr:release',
    );
    expect(crossHit).toBeDefined();
    if (crossHit?.payload.kind === 'artifact') {
      expect(crossHit.payload.collapsed).toBe(true);
      expect(crossHit.payload.canvasId).toBe('release');
      expect(crossHit.payload.layout?.x).toBe(520);
    }

    // Archived artifact remains under :archived with archived: true
    const archivedHit = items.find((it) => it.id === 'artifact:com.pulsehub.artifact.archived-doc:archived');
    expect(archivedHit).toBeDefined();
    if (archivedHit?.payload.kind === 'artifact') {
      expect(archivedHit.payload.archived).toBe(true);
      expect(archivedHit.payload.collapsed).toBeUndefined();
    }
  });

  it('provides clean bilingual copy with zero internal jargon', () => {
    const forbidden = /\b(ACP|MCP|visible|archivedAt|0 FPS|com\.pulsehub)\b/i;
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const s = getDictionary(locale).acpSession;
      const cp = getDictionary(locale).commandPalette;
      const samples = [
        s.artifactsCollapseLabel(1),
        s.artifactsCollapseLabel(3),
        s.artifactsPartialCollapseLabel(1, 3),
        s.artifactsExpandLabel(1),
        s.artifactsExpandLabel(3),
        s.artifactsCollapseTitle(2),
        s.artifactsPartialCollapseTitle(1, 3),
        s.artifactsExpandTitle(2),
        cp.collapsedBadge,
        cp.expandArtifactHint,
      ];
      for (const text of samples) {
        expect(text.trim().length).toBeGreaterThan(0);
        expect(text).not.toMatch(forbidden);
      }
    }
  });
});
