import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeDescriptorAutoLayout,
  type AutoLayoutStrategy,
} from '../src/features/canvas/engine/AutoLayout';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { computeNextAcpCardLayout } from '@features/agent/timeline/model/acp-timeline/layout';
import { computeAcpCardRenderedBox } from '../src/features/agent/session/model/acpCardGeometry';
import { computeRenderedBox } from '../src/features/widgets/model/widgetGeometry';
import { computeFitToViewViewport } from '../src/features/canvas/engine/Viewport';
import {
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpSessionCardRecord,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import { buildDefaultPreviewDrawerRecord } from '@platform/preview/acpPreviewRuntime';

function makeAcpCard(
  sessionId: string,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: sessionId,
    engine: 'codex',
    cwd: '/tmp/pulse-hub',
    parentSessionId: null,
    archived: false,
    x: CANVAS_SAFE_ORIGIN_X,
    y: CANVAS_SAFE_ORIGIN_Y,
    w: DEFAULT_ACP_CARD_WIDTH,
    h: DEFAULT_ACP_CARD_HEIGHT,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeWidgetBundle(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  hasActions = false,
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
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: hasActions
          ? [
              {
                id: 'refresh',
                label: 'Refresh',
                type: 'http_webhook',
                url: 'http://127.0.0.1:4820/api/v1/health',
                method: 'GET',
              },
            ]
          : [],
      },
      viewJs: 'export function render() { return false; }',
    },
    allowAiRead: true,
    layout: {
      canvasId: 'default',
      widgetId: id,
      x,
      y,
      w,
      h,
      visible: true,
      zIndex: 1,
      pinned: false,
    },
    state: null,
    config: null,
  };
}

function boxesOverlap(a: RenderedBox, b: RenderedBox, minGap = 0): boolean {
  const ox = a.x < b.x + b.width + minGap - 0.5 && b.x < a.x + a.width + minGap - 0.5;
  const oy = a.y < b.y + b.height + minGap - 0.5 && b.y < a.y + a.height + minGap - 0.5;
  return ox && oy;
}

describe('Issue #156: Default ACP Card Height (440px) & Dynamic Vertical Slot Step', () => {
  it('uses unified 360x440 default dimensions (472px outer height) without hardcoded 280 defaults', () => {
    expect(DEFAULT_ACP_CARD_WIDTH).toBe(360);
    expect(DEFAULT_ACP_CARD_HEIGHT).toBe(440);

    const rendered = computeAcpCardRenderedBox({
      x: CANVAS_SAFE_ORIGIN_X,
      y: CANVAS_SAFE_ORIGIN_Y,
      w: DEFAULT_ACP_CARD_WIDTH,
      h: DEFAULT_ACP_CARD_HEIGHT,
    });
    expect(rendered).toEqual({
      x: CANVAS_SAFE_ORIGIN_X,
      y: CANVAS_SAFE_ORIGIN_Y,
      width: 360 + WIDGET_FRAME_BORDER_PX,
      height: 440 + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
    });
    expect(rendered.width).toBe(362);
    expect(rendered.height).toBe(472);

    const drawerRecord = buildDefaultPreviewDrawerRecord('claude', '/tmp/repo', 'ask', 'default');
    expect(drawerRecord.w).toBe(DEFAULT_ACP_CARD_WIDTH);
    expect(drawerRecord.h).toBe(DEFAULT_ACP_CARD_HEIGHT);

    // Ensure scattered hardcoded h: 280 ACP defaults were eliminated
    for (const relPath of [
      'src/features/agent/timeline/model/acpSessionTimeline.ts',
      'src/platform/preview/acpPreviewRuntime.ts',
      'src/features/agent/drawer/components/AcpDrawer.tsx',
      'src/features/agent/session/hooks/useAcpSessionActions.ts',
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      expect(src, `${relPath} should not hardcode h: 280`).not.toMatch(/\bh:\s*280\b/);
    }
  });

  it('places consecutive default-height ACP cards in clean non-overlapping rows without empty holes', () => {
    const cards: AcpSessionCardRecord[] = [];
    const boxes: RenderedBox[] = [];

    for (let i = 0; i < 9; i++) {
      const slot = computeNextAcpCardLayout([], cards, 'default');
      expect(slot.w).toBe(DEFAULT_ACP_CARD_WIDTH);
      expect(slot.h).toBe(DEFAULT_ACP_CARD_HEIGHT);
      const card = makeAcpCard(`acp-${i + 1}`, slot);
      const box = computeAcpCardRenderedBox(card);

      for (const existing of boxes) {
        expect(
          boxesOverlap(box, existing, CANVAS_RECOMMENDED_GAP),
          `card ${i + 1} overlapped or violated gap against existing box`,
        ).toBe(false);
      }

      cards.push(card);
      boxes.push(box);
    }

    // 3x3 layout: y = 80, 580, 1080 (each row step = 500px; outer height 472 + 24 gap -> snapped 500)
    expect(cards.map((c) => [c.x, c.y])).toEqual([
      [60, 80],
      [460, 80],
      [860, 80],
      [60, 580],
      [460, 580],
      [860, 580],
      [60, 1080],
      [460, 1080],
      [860, 1080],
    ]);

    // Vertical gap between row 0 and row 1 is 580 - (80 + 472) = 28px (strictly >= 24 and compact <= 44)
    const verticalGap = cards[3].y - (cards[0].y + boxes[0].height);
    expect(verticalGap).toBeGreaterThanOrEqual(CANVAS_RECOMMENDED_GAP);
    expect(verticalGap).toBeLessThanOrEqual(CANVAS_RECOMMENDED_GAP + 20);
  });

  it('packs mixed legacy-height (280px), default-height (440px), and widget cards tightly without overlap', () => {
    // Col 0: new default-height ACP card (80..552)
    // Col 1: legacy persisted 280px ACP card (80..392)
    // Col 2: compact widget with action bar (80..312)
    const bundles = [makeWidgetBundle('w-short', 860, 80, 320, 160, true)];
    const cards: AcpSessionCardRecord[] = [
      makeAcpCard('acp-new', { x: 60, y: 80, w: 360, h: 440, zIndex: 2 }),
      makeAcpCard('acp-legacy', { x: 460, y: 80, w: 360, h: 280, zIndex: 3 }),
    ];

    // Next card should slot directly below the shortest column (col 2: bottom = 80 + 160 + 72 = 312 -> 312+24=336 -> 340)
    const slotA = computeNextAcpCardLayout(bundles, cards, 'default');
    expect(slotA.x).toBe(860);
    expect(slotA.y).toBe(340);
    expect(slotA.h).toBe(DEFAULT_ACP_CARD_HEIGHT);
    cards.push(makeAcpCard('acp-slot-a', slotA));

    // Following card should slot below legacy 280px card in col 1 (bottom = 80 + 312 = 392 -> 392+24=416 -> 420)
    const slotB = computeNextAcpCardLayout(bundles, cards, 'default');
    expect(slotB.x).toBe(460);
    expect(slotB.y).toBe(420);
    cards.push(makeAcpCard('acp-slot-b', slotB));

    // Following card should slot below new 440px card in col 0 (bottom = 80 + 472 = 552 -> 552+24=576 -> 580)
    const slotC = computeNextAcpCardLayout(bundles, cards, 'default');
    expect(slotC.x).toBe(60);
    expect(slotC.y).toBe(580);
    cards.push(makeAcpCard('acp-slot-c', slotC));

    const allBoxes: RenderedBox[] = [
      ...bundles
        .filter((b): b is WidgetBundle & { layout: NonNullable<WidgetBundle['layout']> } =>
          Boolean(b.layout),
        )
        .map((b) => computeRenderedBox(b.layout, b.package)),
      ...cards.map((c) => computeAcpCardRenderedBox(c)),
    ];
    for (let i = 0; i < allBoxes.length; i++) {
      for (let j = i + 1; j < allBoxes.length; j++) {
        expect(boxesOverlap(allBoxes[i], allBoxes[j], CANVAS_RECOMMENDED_GAP)).toBe(false);
      }
    }
  });

  it('cascades default-height child cards with parentSessionId cleanly without overlap', () => {
    const parent = makeAcpCard('acp-parent', { x: 60, y: 80 });
    const cards: AcpSessionCardRecord[] = [parent];

    const c1 = computeNextAcpCardLayout([], cards, 'default', undefined, undefined, 'acp-parent');
    expect(c1).toMatchObject({ x: 460, y: 80, w: 360, h: 440 });
    cards.push(makeAcpCard('acp-c1', { ...c1, parentSessionId: 'acp-parent' }));

    const c2 = computeNextAcpCardLayout([], cards, 'default', undefined, undefined, 'acp-parent');
    expect(c2).toMatchObject({ x: 460, y: 580, w: 360, h: 440 });
    cards.push(makeAcpCard('acp-c2', { ...c2, parentSessionId: 'acp-parent' }));

    const c3 = computeNextAcpCardLayout([], cards, 'default', undefined, undefined, 'acp-parent');
    expect(c3).toMatchObject({ x: 460, y: 1080, w: 360, h: 440 });
    cards.push(makeAcpCard('acp-c3', { ...c3, parentSessionId: 'acp-parent' }));

    const boxes = cards.map((c) => computeAcpCardRenderedBox(c));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(boxesOverlap(boxes[i], boxes[j], CANVAS_RECOMMENDED_GAP)).toBe(false);
      }
    }
  });

  it('preserves existing legacy/custom ACP card heights in auto-layout and fits all cards cleanly into view', () => {
    const bundles = [makeWidgetBundle('w-metrics', 60, 80, 320, 200)];
    const cards: AcpSessionCardRecord[] = [
      makeAcpCard('acp-legacy-280', { x: 60, y: 80, w: 360, h: 280 }),
      makeAcpCard('acp-new-440', { x: 460, y: 80, w: 360, h: 440 }),
      makeAcpCard('acp-custom-620', { x: 860, y: 80, w: 420, h: 620 }),
      makeAcpCard('acp-new-440-b', { x: 60, y: 580, w: 360, h: 440 }),
    ];

    registerWorkspaceCardKinds();
    const strategies: AutoLayoutStrategy[] = ['grid', 'masonry', 'focus'];
    for (const strategy of strategies) {
      const descriptors = resolveCardDescriptors([...bundles, ...cards], {
        canvasId: 'default',
      });
      const rawOutcome = computeDescriptorAutoLayout(descriptors, strategy, 2, 'default');
      const outcome = {
        widgets: [...(rawOutcome.byKind.widget ?? []), ...(rawOutcome.byKind.artifact ?? [])],
        acpSessions: rawOutcome.byKind.acp ?? [],
      };
      expect(outcome.acpSessions).toHaveLength(4);

      const byId = new Map(outcome.acpSessions.map((item) => [item.widgetId, item]));
      expect(byId.get('acp-legacy-280')?.h).toBe(280);
      expect(byId.get('acp-new-440')?.h).toBe(440);
      expect(byId.get('acp-custom-620')?.h).toBe(620);
      expect(byId.get('acp-new-440-b')?.h).toBe(440);

      const allBoxes: RenderedBox[] = [
        ...outcome.widgets.map((w) => computeRenderedBox(w, bundles[0].package)),
        ...outcome.acpSessions.map((item) =>
          computeAcpCardRenderedBox({ x: item.x, y: item.y, w: item.w, h: item.h }),
        ),
      ];
      for (let i = 0; i < allBoxes.length; i++) {
        for (let j = i + 1; j < allBoxes.length; j++) {
          expect(
            boxesOverlap(allBoxes[i], allBoxes[j], 0),
            `overlap detected in ${strategy} auto-layout`,
          ).toBe(false);
        }
      }

      const fit = computeFitToViewViewport(allBoxes, { width: 1280, height: 800 });
      expect(fit).not.toBeNull();
      if (fit) {
        for (const box of allBoxes) {
          const left = box.x * fit.scale + fit.offsetX;
          const top = box.y * fit.scale + fit.offsetY;
          const right = (box.x + box.width) * fit.scale + fit.offsetX;
          const bottom = (box.y + box.height) * fit.scale + fit.offsetY;
          expect(left).toBeGreaterThanOrEqual(0);
          expect(top).toBeGreaterThanOrEqual(0);
          expect(right).toBeLessThanOrEqual(1280);
          expect(bottom).toBeLessThanOrEqual(800);
        }
      }
    }
  });
});
