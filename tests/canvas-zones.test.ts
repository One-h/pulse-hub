import { describe, expect, it } from 'vitest';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  collectZoneCardGeometries,
  computeEmptyZoneAtViewportCenter,
  computeZoneAndCardsDragCommit,
  computeZoneBoundsFromBoxes,
  computeZoneCreationFromSelection,
  computeZoneLocalArrange,
  computeZoneMemberships,
  isCardCenterInZone,
  nextCanvasZoneColor,
  normalizeCanvasZone,
  normalizeCanvasZoneList,
  ZONE_COLLAPSED_HEIGHT,
  ZONE_HEADER_HEIGHT,
  ZONE_PADDING_BOTTOM,
  ZONE_PADDING_TOP,
  ZONE_PADDING_X,
} from '../src/features/canvas/engine/canvasZones';
import {
  collectMinimapCards,
  collectMinimapZones,
  computeMinimapProjection,
} from '../src/features/canvas/engine/minimapGeometry';
import type { AcpSessionCardRecord, CanvasZone, WidgetBundle } from '@contracts';

function makeWidgetBundle(params: {
  id: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  pinned?: boolean;
  artifact?: boolean;
  canvasId?: string;
}): WidgetBundle {
  const {
    id,
    x,
    y,
    w = 320,
    h = 180,
    pinned = false,
    artifact = false,
    canvasId = 'default',
  } = params;
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w, h },
        topics: [],
        sources: [],
        resolvers: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        notificationPresets: [],
        allowAiRead: true,
        defaultPinned: false,
        artifact: artifact
          ? {
              artifactId: `${id}-art`,
              kind: 'markdown',
              version: 1,
              liveStatus: 'static',
            }
          : undefined,
      },
      viewJs: 'export function render() { return false; }',
    },
    layout: {
      canvasId,
      widgetId: id,
      x,
      y,
      w,
      h,
      visible: true,
      zIndex: 1,
      pinned,
    },
    allowAiRead: true,
  };
}

function makeAcpSession(params: {
  sessionId: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  pinned?: boolean;
  canvasId?: string;
}): AcpSessionCardRecord {
  const {
    sessionId,
    x,
    y,
    w = 360,
    h = 220,
    pinned = false,
    canvasId = 'default',
  } = params;
  return {
    sessionId,
    canvasId,
    title: sessionId,
    engine: 'claude',
    cwd: '/tmp/repo',
    args: [],
    archived: false,
    x,
    y,
    w,
    h,
    visible: true,
    zIndex: 2,
    pinned,
    status: 'idle',
    availableModels: [],
    modelSwitchSupported: true,
    availableThoughtLevels: [],
    thoughtLevelSwitchSupported: false,
    permissionMode: 'ask',
    autoDeliverArtifacts: false,
    observerPaused: false,
    timeline: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function makeZone(overrides: Partial<CanvasZone> & Pick<CanvasZone, 'id'>): CanvasZone {
  return {
    canvasId: 'default',
    title: '研发区',
    color: 'blue',
    x: 40,
    y: 60,
    w: 800,
    h: 520,
    zIndex: 1,
    collapsed: false,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('canvasZones pure logic', () => {
  it('assigns widgets, artifacts, and ACP cards by center point, excludes pinned, and resolves overlap by highest zIndex', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({ id: 'w-in-low', x: 80, y: 120 }),
      makeWidgetBundle({ id: 'w-in-overlap', x: 420, y: 180, artifact: true }),
      makeWidgetBundle({ id: 'w-pinned', x: 100, y: 140, pinned: true }),
      makeWidgetBundle({ id: 'w-outside', x: 1200, y: 120 }),
    ];
    const acpSessions: AcpSessionCardRecord[] = [
      makeAcpSession({ sessionId: 'acp-in-high', x: 520, y: 180 }),
      makeAcpSession({ sessionId: 'acp-pinned', x: 540, y: 200, pinned: true }),
    ];

    const zoneLow = makeZone({ id: 'z-low', x: 40, y: 80, w: 640, h: 480, zIndex: 1 });
    const zoneHigh = makeZone({ id: 'z-high', x: 380, y: 80, w: 600, h: 480, zIndex: 5, collapsed: true });

    registerWorkspaceCardKinds();
    const cards = collectZoneCardGeometries({
      canvasId: 'default',
      cards: resolveCardDescriptors([...bundles, ...acpSessions], { canvasId: 'default' }),
    });
    const membership = computeZoneMemberships([zoneLow, zoneHigh], cards);

    expect(membership.cardToZoneId.get('w-in-low')).toBe('z-low');
    // Center of w-in-overlap (420 + 161 = 581) falls inside both z-low and z-high -> z-high wins
    expect(membership.cardToZoneId.get('w-in-overlap')).toBe('z-high');
    expect(membership.cardToZoneId.get('acp-in-high')).toBe('z-high');
    // Pinned cards are never captured by zones
    expect(membership.cardToZoneId.has('w-pinned')).toBe(false);
    expect(membership.cardToZoneId.has('acp-pinned')).toBe(false);
    // Outside card belongs to no zone
    expect(membership.cardToZoneId.has('w-outside')).toBe(false);
    // Collapsed zone hides its assigned cards logically without dropping membership
    expect(membership.collapsedCardIds.has('w-in-overlap')).toBe(true);
    expect(membership.collapsedCardIds.has('acp-in-high')).toBe(true);
    expect(membership.collapsedCardIds.has('w-in-low')).toBe(false);
  });

  it('computes grid-snapped bounds from selected cards with header and padding clearance', () => {
    const bundles = [
      makeWidgetBundle({ id: 'w1', x: 105, y: 145, w: 320, h: 180 }),
      makeWidgetBundle({ id: 'w2', x: 460, y: 200, w: 300, h: 160 }),
      makeWidgetBundle({ id: 'w3-pinned', x: 20, y: 20, pinned: true }),
    ];
    registerWorkspaceCardKinds();
    const cards = collectZoneCardGeometries({
      canvasId: 'default',
      cards: resolveCardDescriptors(bundles, { canvasId: 'default' }),
    });

    const created = computeZoneCreationFromSelection({
      canvasId: 'default',
      selectedIds: new Set(['w1', 'w2', 'w3-pinned']),
      cards,
      existingZones: [],
      title: '核心链路',
      id: 'zone-created',
      nowMs: 2000,
    });

    expect(created).not.toBeNull();
    expect(created!.x % 20).toBe(0);
    expect(created!.y % 20).toBe(0);
    expect(created!.w % 20).toBe(0);
    expect(created!.h % 20).toBe(0);
    expect(created!.x).toBeLessThanOrEqual(105 - ZONE_PADDING_X);
    expect(created!.y).toBeLessThanOrEqual(145 - ZONE_HEADER_HEIGHT - ZONE_PADDING_TOP);
    expect(created!.y + created!.h).toBeGreaterThanOrEqual(200 + 160 + 32 + ZONE_PADDING_BOTTOM);

    // Every selected unpinned card center is inside the created zone
    for (const card of cards.filter((c) => !c.pinned)) {
      expect(isCardCenterInZone(card.box, created!)).toBe(true);
    }

    // Bounds helper returns null on empty boxes
    expect(computeZoneBoundsFromBoxes([])).toBeNull();
  });

  it('moves zone and all member cards together by exact snapped delta', () => {
    const zone = makeZone({ id: 'z1', x: 100, y: 120, w: 600, h: 400 });
    const bundles = [
      makeWidgetBundle({ id: 'w-in', x: 140, y: 190 }),
      makeWidgetBundle({ id: 'w-out', x: 900, y: 190 }),
    ];
    const acpSessions = [makeAcpSession({ sessionId: 'acp-in', x: 260, y: 260 })];

    registerWorkspaceCardKinds();
    const cards = collectZoneCardGeometries({
      canvasId: 'default',
      cards: resolveCardDescriptors([...bundles, ...acpSessions], { canvasId: 'default' }),
    });
    const { cardsByZoneId } = computeZoneMemberships([zone], cards);
    const members = cardsByZoneId.get('z1') ?? [];
    expect(members.map((m) => m.id).sort()).toEqual(['acp-in', 'w-in']);

    const commit = computeZoneAndCardsDragCommit({
      zone,
      memberCards: members,
      rawDx: 133,
      rawDy: -37,
      nowMs: 5000,
    });

    // Snaps zone delta to 20px grid: 100 + 133 = 233 -> 240 (+140), 120 - 37 = 83 -> 80 (-40)
    expect(commit.nextZone.x).toBe(240);
    expect(commit.nextZone.y).toBe(80);
    expect(commit.appliedDx).toBe(140);
    expect(commit.appliedDy).toBe(-40);

    const movedWidget = commit.nextCardLayouts.find((l) => l.widgetId === 'w-in');
    const movedAcp = commit.nextCardLayouts.find((l) => l.widgetId === 'acp-in');
    expect(movedWidget).toMatchObject({ x: 280, y: 150 });
    expect(movedAcp).toMatchObject({ x: 400, y: 220 });
    expect(commit.nextCardLayouts.some((l) => l.widgetId === 'w-out')).toBe(false);
  });

  it('locally arranges only cards inside the target zone and expands height if needed', () => {
    const zone = makeZone({ id: 'z-local', x: 100, y: 100, w: 720, h: 260 });
    const bundles = [
      makeWidgetBundle({ id: 'w-a', x: 180, y: 180, w: 320, h: 180 }),
      makeWidgetBundle({ id: 'w-b', x: 200, y: 200, w: 320, h: 180 }),
      makeWidgetBundle({ id: 'w-c', x: 220, y: 220, w: 320, h: 180 }),
      makeWidgetBundle({ id: 'w-outside', x: 1100, y: 220, w: 320, h: 180 }),
    ];

    registerWorkspaceCardKinds();
    const cards = collectZoneCardGeometries({
      canvasId: 'default',
      cards: resolveCardDescriptors(bundles, { canvasId: 'default' }),
    });
    const { cardsByZoneId } = computeZoneMemberships([zone], cards);
    const members = cardsByZoneId.get('z-local') ?? [];
    expect(members).toHaveLength(3);

    const { nextZone, nextCardLayouts } = computeZoneLocalArrange({
      zone,
      memberCards: members,
      nowMs: 6000,
    });

    expect(nextCardLayouts).toHaveLength(3);
    expect(nextCardLayouts.some((l) => l.widgetId === 'w-outside')).toBe(false);

    // Arranged cards must not overlap each other
    for (let i = 0; i < nextCardLayouts.length; i += 1) {
      for (let j = i + 1; j < nextCardLayouts.length; j += 1) {
        const a = nextCardLayouts[i];
        const b = nextCardLayouts[j];
        const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    // Zone height grows smoothly to completely enclose the 2 rows of arranged cards
    expect(nextZone.h).toBeGreaterThan(zone.h);
    for (const item of nextCardLayouts) {
      expect(item.x).toBeGreaterThanOrEqual(nextZone.x + ZONE_PADDING_X);
      expect(item.y).toBeGreaterThanOrEqual(nextZone.y + ZONE_HEADER_HEIGHT + ZONE_PADDING_TOP);
      expect(item.y + item.h).toBeLessThanOrEqual(nextZone.y + nextZone.h);
    }
  });

  it('creates empty zone at viewport center and cycles colors cleanly', () => {
    const emptyZone = computeEmptyZoneAtViewportCenter({
      canvasId: 'default',
      viewport: { offsetX: -200, offsetY: -100, scale: 0.5 },
      containerSize: { width: 1000, height: 800 },
      existingZones: [],
      title: '新区域',
    });
    expect(emptyZone.x % 20).toBe(0);
    expect(emptyZone.y % 20).toBe(0);
    expect(emptyZone.color).toBe('blue');
    expect(nextCanvasZoneColor('blue')).toBe('teal');
    expect(nextCanvasZoneColor('gray')).toBe('blue');
  });

  it('projects zone outlines into minimap and hides collapsed zone member cards', () => {
    const bundles = [
      makeWidgetBundle({ id: 'w-collapsed', x: 80, y: 120 }),
      makeWidgetBundle({ id: 'w-visible', x: 920, y: 120 }),
    ];
    const zCollapsed = makeZone({
      id: 'z-collapsed',
      x: 40,
      y: 80,
      w: 440,
      h: 360,
      collapsed: true,
      color: 'orange',
    });
    const zOpen = makeZone({
      id: 'z-open',
      x: 880,
      y: 80,
      w: 440,
      h: 360,
      collapsed: false,
      color: 'teal',
    });

    registerWorkspaceCardKinds();
    const cardsGeo = collectZoneCardGeometries({
      canvasId: 'default',
      cards: resolveCardDescriptors(bundles, { canvasId: 'default' }),
    });
    const membership = computeZoneMemberships([zCollapsed, zOpen], cardsGeo);
    const minimapZones = collectMinimapZones('default', [zCollapsed, zOpen]);
    expect(minimapZones).toHaveLength(2);
    expect(minimapZones.find((z) => z.id === 'z-collapsed')?.box.height).toBe(ZONE_COLLAPSED_HEIGHT);

    const minimapCards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors(bundles, { canvasId: 'default' }),
      collapsedCardIds: membership.collapsedCardIds,
    });
    expect(minimapCards.map((c) => c.id)).toEqual(['w-visible']);

    const projection = computeMinimapProjection({
      cards: minimapCards,
      zones: minimapZones,
      viewport: { offsetX: 0, offsetY: 0, scale: 1 },
      containerSize: { width: 1280, height: 800 },
    });
    expect(projection.zones).toHaveLength(2);
    expect(projection.zones[0].rect.width).toBeGreaterThan(0);
    expect(projection.zones[0].rect.height).toBeGreaterThan(0);
  });

  it('safely handles null, undefined, and malformed IPC zone payloads without throwing', () => {
    expect(normalizeCanvasZoneList(null)).toEqual([]);
    expect(normalizeCanvasZoneList(undefined)).toEqual([]);
    expect(normalizeCanvasZoneList({ unexpected: true })).toEqual([]);
    expect(normalizeCanvasZone(null)).toBeNull();
    expect(normalizeCanvasZone({ id: 'bad', title: '', x: 0, y: 0, w: 100, h: 100 })).toBeNull();
    expect(normalizeCanvasZone({ id: 'bad-w', title: 'X', x: 0, y: 0, w: 0, h: 100 })).toBeNull();

    const mixed = normalizeCanvasZoneList([
      null,
      { id: 'bad-missing-title', x: 0, y: 0, w: 300, h: 200 },
      {
        id: 'valid-zone',
        title: ' 研发分区 ',
        color: 'unknown-color',
        x: 40,
        y: 60,
        w: 400,
        h: 300,
      },
    ]);
    expect(mixed).toHaveLength(1);
    expect(mixed[0]).toMatchObject({
      id: 'valid-zone',
      canvasId: 'default',
      title: '研发分区',
      color: 'blue',
      collapsed: false,
    });

    const nullZonesArg = null as unknown as CanvasZone[];
    const emptyMembership = computeZoneMemberships(nullZonesArg, []);
    expect(emptyMembership.cardToZoneId.size).toBe(0);
    expect(emptyMembership.collapsedCardIds.size).toBe(0);
    expect(collectMinimapZones('default', nullZonesArg)).toEqual([]);
  });
});
