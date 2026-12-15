import { describe, expect, it } from 'vitest';
import { computeNextAcpCardLayout } from '@features/agent/timeline/model/acp-timeline/layout';
import { computeAcpCardRenderedBox } from '../src/features/agent/session/model/acpCardGeometry';
import { computeRenderedBox } from '../src/features/widgets/model/widgetGeometry';
import { computeRevealBoxViewport, computeViewportWorldRect } from '../src/features/canvas/engine/Viewport';
import { isBoxFullyInViewport } from '../src/features/canvas/engine/viewportVisibilityGuard';
import {
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  type AcpSessionCardRecord,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import { findViewportFirstSlot } from '../src/features/canvas/engine/viewportPlacement';
import { placeCardInPreviewSnapshot } from '@platform/preview/previewPlacement';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';

registerWorkspaceCardKinds();

function makeAcpCard(
  sessionId: string,
  x: number,
  y: number,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  const now = Date.now();
  return {
    sessionId,
    canvasId: 'default',
    title: sessionId,
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/workspace',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x,
    y,
    w: DEFAULT_ACP_CARD_WIDTH,
    h: DEFAULT_ACP_CARD_HEIGHT,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    lastError: null,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeWidgetBundle(
  id: string,
  x: number,
  y: number,
  w = 340,
  h = 240,
  canvasId = 'default',
): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w, h },
        topics: [],
        sources: [],
        permissions: { network: [] },
        actions: [],
        configSchema: {},
      },
      viewJs: '',
    },
    state: null,
    allowAiRead: true,
    layout: {
      canvasId,
      widgetId: id,
      x,
      y,
      w,
      h,
      visible: true,
      zIndex: 1,
      pinned: false,
    },
  };
}

function boxesOverlapWithGap(a: RenderedBox, b: RenderedBox, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap - 0.5 &&
    a.x + a.width + gap - 0.5 > b.x &&
    a.y < b.y + b.height + gap - 0.5 &&
    a.y + a.height + gap - 0.5 > b.y
  );
}

describe('ACP & Widget Viewport-First Placement (Issue #308)', () => {
  it('computes viewport world rect and full containment accurately across zoom scales', () => {
    const vp = { offsetX: -1800, offsetY: -2400, scale: 1 };
    const container = { width: 1280, height: 800 };
    const worldRect = computeViewportWorldRect(vp, container, { topInset: 64, bottomInset: 76 });
    expect(worldRect).toEqual({
      x: 1800,
      y: 2464,
      width: 1280,
      height: 660,
    });

    expect(
      isBoxFullyInViewport(
        { x: 2000, y: 2500, width: 382, height: 492 },
        vp,
        container,
        { topInset: 64, bottomInset: 76 },
      ),
    ).toBe(true);

    expect(
      isBoxFullyInViewport(
        { x: 2900, y: 2500, width: 382, height: 492 },
        vp,
        container,
        { topInset: 64, bottomInset: 76 },
      ),
    ).toBe(false);

    // Zoomed out to 0.5x doubles the visible world extents
    const zoomedOutRect = computeViewportWorldRect(
      { offsetX: -900, offsetY: -1200, scale: 0.5 },
      container,
      { topInset: 64, bottomInset: 76 },
    );
    expect(zoomedOutRect.x).toBe(1800);
    expect(zoomedOutRect.y).toBe(2528);
    expect(zoomedOutRect.width).toBe(2560);
    expect(zoomedOutRect.height).toBe(1320);
  });

  it('places a new ACP card strictly inside a remote viewport with zero overlap and 20px grid snap', () => {
    const remoteViewport: RenderedBox = { x: 1800, y: 2400, width: 1280, height: 680 };
    // Heavy cluster back near world origin + two cards occupying parts of the remote viewport
    const originCards = Array.from({ length: 12 }, (_, idx) =>
      makeAcpCard(`origin-${idx}`, 60 + (idx % 3) * 420, 80 + Math.floor(idx / 3) * 540),
    );
    const localCenterBlocker = makeAcpCard('local-center', 2240, 2480);
    const localWidget = makeWidgetBundle('widget-remote-left', 1820, 2480, 340, 420);

    const slot = computeNextAcpCardLayout(
      [localWidget],
      [...originCards, localCenterBlocker],
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      null,
      remoteViewport,
    );

    const placedBox = computeAcpCardRenderedBox(slot);
    expect(slot.x % CANVAS_GRID_SNAP).toBe(0);
    expect(slot.y % CANVAS_GRID_SNAP).toBe(0);

    // Strictly inside remote viewport safe area
    expect(placedBox.x).toBeGreaterThanOrEqual(remoteViewport.x);
    expect(placedBox.x + placedBox.width).toBeLessThanOrEqual(
      remoteViewport.x + remoteViewport.width,
    );
    expect(placedBox.y).toBeGreaterThanOrEqual(remoteViewport.y);
    expect(placedBox.y + placedBox.height).toBeLessThanOrEqual(
      remoteViewport.y + remoteViewport.height,
    );

    // Zero overlap with all existing ACP cards and widgets
    const allOccupied: RenderedBox[] = [
      computeRenderedBox(localWidget.layout!, localWidget.package),
      ...originCards.map((c) => computeAcpCardRenderedBox(c)),
      computeAcpCardRenderedBox(localCenterBlocker),
    ];
    for (const box of allOccupied) {
      expect(boxesOverlapWithGap(placedBox, box, CANVAS_RECOMMENDED_GAP)).toBe(false);
    }
  });

  it('falls back to the nearest ring outside the viewport (Right -> Bottom -> Left -> Top) when viewport is full', () => {
    const remoteViewport: RenderedBox = { x: 1800, y: 2400, width: 1220, height: 560 };
    // Fill the entire remote viewport width & height with 3 side-by-side ACP cards
    const packedViewportCards = [
      makeAcpCard('pack-1', 1800, 2400, { w: 380, h: 530 }),
      makeAcpCard('pack-2', 2220, 2400, { w: 380, h: 530 }),
      makeAcpCard('pack-3', 2640, 2400, { w: 380, h: 530 }),
    ];

    // 1. Viewport packed -> should land directly to the right of viewport, NOT at origin (60, 80)
    const rightSlot = computeNextAcpCardLayout(
      [],
      packedViewportCards,
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      null,
      remoteViewport,
    );
    const rightBox = computeAcpCardRenderedBox(rightSlot);
    expect(rightSlot.x % CANVAS_GRID_SNAP).toBe(0);
    expect(rightSlot.y % CANVAS_GRID_SNAP).toBe(0);
    expect(rightSlot.x).toBeGreaterThanOrEqual(remoteViewport.x + remoteViewport.width);
    expect(rightSlot.x).toBeLessThan(remoteViewport.x + remoteViewport.width + 120);
    expect(Math.abs(rightSlot.y - remoteViewport.y)).toBeLessThan(200);
    for (const card of packedViewportCards) {
      expect(
        boxesOverlapWithGap(rightBox, computeAcpCardRenderedBox(card), CANVAS_RECOMMENDED_GAP),
      ).toBe(false);
    }

    // 2. When Right side is also occupied, should pick Bottom side near the viewport
    const rightBlocker = makeAcpCard('right-block', rightSlot.x, 2360, { w: 420, h: 640 });
    const bottomSlot = computeNextAcpCardLayout(
      [],
      [...packedViewportCards, rightBlocker],
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      null,
      remoteViewport,
    );
    const bottomBox = computeAcpCardRenderedBox(bottomSlot);
    expect(bottomSlot.y).toBeGreaterThanOrEqual(remoteViewport.y + remoteViewport.height);
    expect(bottomSlot.y).toBeLessThan(remoteViewport.y + remoteViewport.height + 120);
    expect(bottomSlot.x).toBeGreaterThanOrEqual(remoteViewport.x - 100);
    expect(bottomSlot.x).toBeLessThanOrEqual(remoteViewport.x + remoteViewport.width);
    for (const card of [...packedViewportCards, rightBlocker]) {
      expect(
        boxesOverlapWithGap(bottomBox, computeAcpCardRenderedBox(card), CANVAS_RECOMMENDED_GAP),
      ).toBe(false);
    }

    // 3. When Right & Bottom sides are both occupied, should pick Left side near the viewport
    const bottomBlockers = [
      makeAcpCard('bottom-block-1', 1780, bottomSlot.y, { w: 420, h: 520 }),
      makeAcpCard('bottom-block-2', 2240, bottomSlot.y, { w: 420, h: 520 }),
      makeAcpCard('bottom-block-3', 2700, bottomSlot.y, { w: 420, h: 520 }),
    ];
    const leftSlot = computeNextAcpCardLayout(
      [],
      [...packedViewportCards, rightBlocker, ...bottomBlockers],
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      null,
      remoteViewport,
    );
    const leftBox = computeAcpCardRenderedBox(leftSlot);
    expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(remoteViewport.x);
    expect(leftBox.x).toBeGreaterThan(remoteViewport.x - 520);
    for (const card of [...packedViewportCards, rightBlocker, ...bottomBlockers]) {
      expect(
        boxesOverlapWithGap(leftBox, computeAcpCardRenderedBox(card), CANVAS_RECOMMENDED_GAP),
      ).toBe(false);
    }
  });

  it('preserves parentSessionId adjacent placement even when viewportWorldRect is far away', () => {
    const parent = makeAcpCard('acp-parent', 100, 120, { w: 380, h: 460 });
    const farViewport: RenderedBox = { x: 4000, y: 5000, width: 1280, height: 700 };

    const childSlot = computeNextAcpCardLayout(
      [],
      [parent],
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      'acp-parent',
      farViewport,
    );

    const parentBox = computeAcpCardRenderedBox(parent);
    expect(childSlot.x).toBeGreaterThanOrEqual(parentBox.x + parentBox.width + CANVAS_RECOMMENDED_GAP);
    expect(childSlot.x).toBeLessThan(parentBox.x + parentBox.width + 80);
    expect(childSlot.y).toBe(parent.y);
  });

  it('keeps legacy origin-anchored placement when viewportWorldRect is omitted or null', () => {
    const existing = [makeAcpCard('c1', CANVAS_SAFE_ORIGIN_X, CANVAS_SAFE_ORIGIN_Y)];
    const slotDefault = computeNextAcpCardLayout([], existing, 'default');
    const slotNull = computeNextAcpCardLayout(
      [],
      existing,
      'default',
      DEFAULT_ACP_CARD_WIDTH,
      DEFAULT_ACP_CARD_HEIGHT,
      null,
      null,
    );
    expect(slotDefault).toEqual(slotNull);
    expect(slotDefault.x).toBe(460);
    expect(slotDefault.y).toBe(CANVAS_SAFE_ORIGIN_Y);
  });

  it('places manually added widgets avoiding both widgets and ACP cards, and supports viewport-first slot search', () => {
    const remoteViewport: RenderedBox = { x: 2000, y: 1600, width: 1200, height: 680 };
    const existingBundle = makeWidgetBundle('w-origin', 60, 80, 360, 260);
    const localAcp = makeAcpCard('acp-local-center', 2400, 1740, { w: 380, h: 460 });

    const vpSlot = findViewportFirstSlot(
      [
        computeRenderedBox(existingBundle.layout!, existingBundle.package),
        computeAcpCardRenderedBox(localAcp),
      ],
      342,
      272,
      remoteViewport,
      20,
    );

    expect(vpSlot.x % CANVAS_GRID_SNAP).toBe(0);
    expect(vpSlot.y % CANVAS_GRID_SNAP).toBe(0);
    expect(vpSlot.x).toBeGreaterThanOrEqual(remoteViewport.x);
    expect(vpSlot.x + 340).toBeLessThanOrEqual(remoteViewport.x + remoteViewport.width);
    expect(vpSlot.y).toBeGreaterThanOrEqual(remoteViewport.y);
    expect(vpSlot.y + 240).toBeLessThanOrEqual(remoteViewport.y + remoteViewport.height);
    expect(
      boxesOverlapWithGap(
        { x: vpSlot.x, y: vpSlot.y, width: 342, height: 272 },
        computeAcpCardRenderedBox(localAcp),
        20,
      ),
    ).toBe(false);

    // Authoritative place_card avoids both widgets and ACP cards from origin
    const placed = placeCardInPreviewSnapshot({
      args: {
        canvasId: 'default',
        kind: 'widget',
        size: { w: 340, h: 240 },
        pinned: false,
      },
      widgets: [existingBundle.package],
      layouts: [existingBundle.layout!],
      acpSessions: [localAcp],
    });
    expect(placed.x).toBe(460);
    expect(placed.y).toBe(CANVAS_SAFE_ORIGIN_Y);
    expect(boxesOverlapWithGap(placed.renderedBox, computeAcpCardRenderedBox(localAcp), 20)).toBe(
      false,
    );
  });

  it('flows consecutive ACP cards left-to-right and wraps cleanly to the next row at default viewport', () => {
    const defaultVp: RenderedBox = { x: 0, y: 64, width: 1280, height: 660 };
    const cards: AcpSessionCardRecord[] = [];
    const positions: Array<[number, number]> = [];
    for (let i = 0; i < 4; i += 1) {
      const slot = computeNextAcpCardLayout(
        [],
        cards,
        'default',
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        null,
        defaultVp,
      );
      positions.push([slot.x, slot.y]);
      cards.push(makeAcpCard(`seq-${i}`, slot.x, slot.y, { w: slot.w, h: slot.h }));
    }
    expect(positions).toEqual([
      [60, 80],
      [460, 80],
      [860, 80],
      [60, 580],
    ]);
  });

  it('reveals a partially overlapping card with minimal pan and centers a fully offscreen card', () => {
    const container = { width: 1440, height: 900 };
    const insets = { topInset: 64, bottomInset: 76 };

    // Card sticking out 28px below safeBottom (824): minimal pan (-28px Y, 0px X) keeps siblings in view
    const partialNext = computeRevealBoxViewport(
      { x: 60, y: 380, width: 362, height: 472 },
      container,
      { offsetX: 0, offsetY: 0, scale: 1 },
      insets,
    );
    expect(partialNext).toEqual({ offsetX: 0, offsetY: -28, scale: 1 });

    // Card completely offscreen: centers smoothly in safe area
    const offscreenNext = computeRevealBoxViewport(
      { x: 80, y: 120, width: 362, height: 472 },
      container,
      { offsetX: -2400, offsetY: -2100, scale: 1 },
      insets,
    );
    expect(
      isBoxFullyInViewport(
        { x: 80, y: 120, width: 362, height: 472 },
        offscreenNext,
        container,
        insets,
      ),
    ).toBe(true);
    expect(offscreenNext.offsetX).toBeCloseTo(720 - (80 + 181), 1);
  });
});
