import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  clampPinnedResizedRect,
  PINNED_SAFE_INSETS,
} from '../src/features/canvas/engine/pinnedLayout';
import {
  collectVisibleCardNodes,
} from '../src/features/canvas/effects/pulseTopology';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  computeCornerResizedRect,
  computeResizedSize,
  MIN_WIDGET_HEIGHT,
  MIN_WIDGET_WIDTH,
  type ResizeCorner,
} from '../src/features/canvas/engine/Viewport';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import type { AcpSessionCardRecord, CanvasLayoutItem, WidgetBundle } from '@contracts';
import {
  applyCardResizeMove,
  buildCardResizeGesture,
  finishCardResizeGesture,
} from '../src/features/canvas/gestures/cardDrag';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeWidgetBundle(
  id: string,
  layoutOverrides: Partial<CanvasLayoutItem> = {},
): WidgetBundle & { layout: CanvasLayoutItem } {
  const layout: CanvasLayoutItem = {
    canvasId: 'default',
    widgetId: id,
    x: 200,
    y: 160,
    w: 360,
    h: 240,
    visible: true,
    zIndex: 2,
    pinned: false,
    ...layoutOverrides,
  };
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: 'Resize Test Card',
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: layout.w, h: layout.h },
        defaultPinned: false,
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        notificationPresets: [],
        allowAiRead: true,
      },
      viewJs: undefined,
      viewHtml: null,
    },
    state: null,
    allowAiRead: true,
    layout,
  };
}

function makeAcpSession(
  sessionId: string,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    engine: 'claude',
    title: 'Resize Agent',
    cwd: '/tmp/resize-demo',
    status: 'idle',
    x: 320,
    y: 200,
    w: 400,
    h: 300,
    visible: true,
    zIndex: 3,
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
    timeline: [],
    ...overrides,
  };
}

function makePointerEvent(clientX: number, clientY: number, pointerId = 1): PointerEvent {
  return {
    clientX,
    clientY,
    pointerId,
    button: 0,
  } as unknown as PointerEvent;
}

describe('L1: Four-Corner Card Resize Geometry, Pinned Clamping, Gestures & Markup (Issue #241)', () => {
  describe('computeCornerResizedRect (Viewport.ts)', () => {
    const orig = { x: 200, y: 160, w: 360, h: 240 };
    const anchorRight = orig.x + orig.w; // 560
    const anchorBottom = orig.y + orig.h; // 400

    it('keeps se backward-compatible with computeResizedSize while anchoring top-left', () => {
      const se = computeCornerResizedRect(orig, 'se', 31, 49);
      const legacy = computeResizedSize(orig.w, orig.h, 31, 49);
      expect(se).toEqual({ x: orig.x, y: orig.y, w: legacy.w, h: legacy.h });
      expect(se).toEqual({ x: 200, y: 160, w: 400, h: 280 });

      const clamped = computeCornerResizedRect(orig, 'se', -500, -500);
      expect(clamped).toEqual({
        x: orig.x,
        y: orig.y,
        w: MIN_WIDGET_WIDTH,
        h: MIN_WIDGET_HEIGHT,
      });
    });

    it('anchors right & top on sw and never drifts right when clamped to MIN_WIDGET_WIDTH', () => {
      const grown = computeCornerResizedRect(orig, 'sw', -58, 42);
      expect(grown).toEqual({ x: 140, y: 160, w: 420, h: 280 });
      expect(grown.x + grown.w).toBe(anchorRight);
      expect(grown.y).toBe(orig.y);

      const minClamped = computeCornerResizedRect(orig, 'sw', 600, -400);
      expect(minClamped).toEqual({
        x: anchorRight - MIN_WIDGET_WIDTH,
        y: orig.y,
        w: MIN_WIDGET_WIDTH,
        h: MIN_WIDGET_HEIGHT,
      });
      expect(minClamped.x + minClamped.w).toBe(anchorRight);
    });

    it('anchors left & bottom on ne and never drifts down when clamped to MIN_WIDGET_HEIGHT', () => {
      const grown = computeCornerResizedRect(orig, 'ne', 44, -62);
      expect(grown).toEqual({ x: 200, y: 100, w: 400, h: 300 });
      expect(grown.x).toBe(orig.x);
      expect(grown.y + grown.h).toBe(anchorBottom);

      const minClamped = computeCornerResizedRect(orig, 'ne', -600, 600);
      expect(minClamped).toEqual({
        x: orig.x,
        y: anchorBottom - MIN_WIDGET_HEIGHT,
        w: MIN_WIDGET_WIDTH,
        h: MIN_WIDGET_HEIGHT,
      });
      expect(minClamped.y + minClamped.h).toBe(anchorBottom);
    });

    it('anchors both right & bottom on nw and never drifts when hitting both min bounds', () => {
      const grown = computeCornerResizedRect(orig, 'nw', -41, -59);
      expect(grown).toEqual({ x: 160, y: 100, w: 400, h: 300 });
      expect(grown.x + grown.w).toBe(anchorRight);
      expect(grown.y + grown.h).toBe(anchorBottom);

      const minClamped = computeCornerResizedRect(orig, 'nw', 800, 800);
      expect(minClamped).toEqual({
        x: anchorRight - MIN_WIDGET_WIDTH,
        y: anchorBottom - MIN_WIDGET_HEIGHT,
        w: MIN_WIDGET_WIDTH,
        h: MIN_WIDGET_HEIGHT,
      });
      expect(minClamped.x + minClamped.w).toBe(anchorRight);
      expect(minClamped.y + minClamped.h).toBe(anchorBottom);
    });

    it('preserves exact opposite-edge anchors even for non-grid initial origins', () => {
      const offGrid = { x: 113, y: 97, w: 300, h: 200 };
      const nw = computeCornerResizedRect(offGrid, 'nw', -40, -20);
      expect(nw.x + nw.w).toBe(offGrid.x + offGrid.w);
      expect(nw.y + nw.h).toBe(offGrid.y + offGrid.h);
      expect(nw).toEqual({ x: 73, y: 77, w: 340, h: 220 });
    });
  });

  describe('clampPinnedResizedRect (pinnedLayout.ts)', () => {
    const viewportSize = { width: 1280, height: 800 };
    const extraW = 2;
    const extraH = 32; // header 30 + border 2

    it('clamps nw against safe.left and safe.top while strictly anchoring right & bottom', () => {
      const orig = { x: 300, y: 200, w: 360, h: 260 };
      const anchorRight = orig.x + orig.w; // 660
      const anchorBottom = orig.y + orig.h; // 460
      const candidate = computeCornerResizedRect(orig, 'nw', -900, -900);

      const clamped = clampPinnedResizedRect(
        orig,
        candidate,
        'nw',
        viewportSize,
        extraW,
        extraH,
        PINNED_SAFE_INSETS,
      );

      expect(clamped.x).toBe(PINNED_SAFE_INSETS.left);
      expect(clamped.y).toBe(PINNED_SAFE_INSETS.top);
      expect(clamped.x + clamped.w).toBe(anchorRight);
      expect(clamped.y + clamped.h).toBe(anchorBottom);
    });

    it('clamps ne against safe.top and right viewport edge while anchoring left & bottom', () => {
      const orig = { x: 700, y: 220, w: 320, h: 220 };
      const anchorBottom = orig.y + orig.h; // 440
      const candidate = computeCornerResizedRect(orig, 'ne', 900, -900);

      const clamped = clampPinnedResizedRect(
        orig,
        candidate,
        'ne',
        viewportSize,
        extraW,
        extraH,
        PINNED_SAFE_INSETS,
      );

      expect(clamped.x).toBe(orig.x);
      expect(clamped.y).toBe(PINNED_SAFE_INSETS.top);
      expect(clamped.x + clamped.w + extraW).toBeLessThanOrEqual(
        viewportSize.width - PINNED_SAFE_INSETS.right,
      );
      expect(clamped.y + clamped.h).toBe(anchorBottom);
    });

    it('clamps sw against safe.left and bottom viewport edge while anchoring right & top', () => {
      const orig = { x: 240, y: 300, w: 340, h: 220 };
      const anchorRight = orig.x + orig.w; // 580
      const candidate = computeCornerResizedRect(orig, 'sw', -800, 900);

      const clamped = clampPinnedResizedRect(
        orig,
        candidate,
        'sw',
        viewportSize,
        extraW,
        extraH,
        PINNED_SAFE_INSETS,
      );

      expect(clamped.x).toBe(PINNED_SAFE_INSETS.left);
      expect(clamped.y).toBe(orig.y);
      expect(clamped.x + clamped.w).toBe(anchorRight);
      expect(clamped.y + clamped.h + extraH).toBeLessThanOrEqual(
        viewportSize.height - PINNED_SAFE_INSETS.bottom,
      );
    });

    it('clamps se against right & bottom safe bounds while anchoring left & top', () => {
      const orig = { x: 800, y: 420, w: 300, h: 200 };
      const candidate = computeCornerResizedRect(orig, 'se', 800, 800);

      const clamped = clampPinnedResizedRect(
        orig,
        candidate,
        'se',
        viewportSize,
        extraW,
        extraH,
        PINNED_SAFE_INSETS,
      );

      expect(clamped.x).toBe(orig.x);
      expect(clamped.y).toBe(orig.y);
      expect(clamped.x + clamped.w + extraW).toBeLessThanOrEqual(
        viewportSize.width - PINNED_SAFE_INSETS.right,
      );
      expect(clamped.y + clamped.h + extraH).toBeLessThanOrEqual(
        viewportSize.height - PINNED_SAFE_INSETS.bottom,
      );
    });
  });

  describe('Resize pointer gesture lifecycle (cardDrag.ts)', () => {
    it('updates x, y, w, h in canvas space on nw resize and persists on pointerup', () => {
      registerWorkspaceCardKinds();
      const bundle = makeWidgetBundle('card.unpinned', { x: 200, y: 180, w: 360, h: 240 });
      const onLayoutChange = vi.fn();

      const gesture = buildCardResizeGesture({
        layout: bundle.layout,
        event: {
          pointerId: 7,
          clientX: 200,
          clientY: 180,
          currentTarget: null,
        } as unknown as React.PointerEvent<HTMLDivElement>,
        corner: 'nw',
        cards: resolveCardDescriptors([bundle], { canvasId: 'default' }),
        cardFrameMap: new Map(),
        viewportSize: { width: 1280, height: 800 },
        pinnedSafeInsets: PINNED_SAFE_INSETS,
      });
      gesture.activated = true;

      // Zoom scale = 1.5 -> moving client (-60, -90) = canvas (-40, -60)
      applyCardResizeMove(
        gesture,
        makePointerEvent(140, 90, 7),
        1.5,
        { width: 1280, height: 800 },
        PINNED_SAFE_INSETS,
      );
      expect({ x: gesture.x, y: gesture.y, w: gesture.w, h: gesture.h }).toEqual({
        x: 160,
        y: 120,
        w: 400,
        h: 300,
      });

      finishCardResizeGesture(gesture, makePointerEvent(140, 90, 7), {
        scale: 1.5,
        activeCanvasId: 'default',
        viewportSize: { width: 1280, height: 800 },
        pinnedSafeInsets: PINNED_SAFE_INSETS,
        onLayoutChange,
      });

      expect(onLayoutChange).toHaveBeenCalledTimes(1);
      expect(onLayoutChange).toHaveBeenCalledWith(
        expect.objectContaining({
          widgetId: 'card.unpinned',
          x: 160,
          y: 120,
          w: 400,
          h: 300,
          pinned: false,
        }),
        { persist: true },
      );
    });

    it('clamps pinned card nw resize at 1:1 viewport scale even when canvas is zoomed', () => {
      registerWorkspaceCardKinds();
      const bundle = makeWidgetBundle('card.pinned', {
        x: 120,
        y: 140,
        w: 300,
        h: 220,
        pinned: true,
      });
      const onLayoutChange = vi.fn();

      const gesture = buildCardResizeGesture({
        layout: bundle.layout,
        event: {
          pointerId: 9,
          clientX: 120,
          clientY: 140,
          currentTarget: null,
        } as unknown as React.PointerEvent<HTMLDivElement>,
        corner: 'nw',
        cards: resolveCardDescriptors([bundle], { canvasId: 'default' }),
        cardFrameMap: new Map(),
        viewportSize: { width: 1280, height: 800 },
        pinnedSafeInsets: PINNED_SAFE_INSETS,
      });
      gesture.activated = true;

      finishCardResizeGesture(gesture, makePointerEvent(-400, -400, 9), {
        scale: 2.0,
        activeCanvasId: 'default',
        viewportSize: { width: 1280, height: 800 },
        pinnedSafeInsets: PINNED_SAFE_INSETS,
        onLayoutChange,
      });

      expect(onLayoutChange).toHaveBeenCalledTimes(1);
      const committed = onLayoutChange.mock.calls[0][0] as CanvasLayoutItem;
      expect(committed.x).toBe(PINNED_SAFE_INSETS.left);
      expect(committed.y).toBe(PINNED_SAFE_INSETS.top);
      expect(committed.x + committed.w).toBe(120 + 300);
      expect(committed.y + committed.h).toBe(140 + 220);
      expect(committed.pinned).toBe(true);
    });
  });

  describe('Topology & component rendering with four-corner preview', () => {
    it('syncs x/y/w/h resize overrides into pulse topology nodes for both widgets and ACP cards', () => {
      const bundle = makeWidgetBundle('card.topo', { x: 200, y: 160, w: 360, h: 240 });
      const acp = makeAcpSession('acp-topo', { x: 400, y: 200, w: 380, h: 260 });
      const overrides = new Map([
        ['card.topo', { x: 160, y: 120, w: 400, h: 280 }],
        ['acp-topo', { x: 360, y: 140, w: 420, h: 320 }],
      ]);

      registerWorkspaceCardKinds();
      const widgetNodes = collectVisibleCardNodes(
        resolveCardDescriptors([bundle], { canvasId: 'default' }),
        overrides,
      );
      expect(widgetNodes[0].box).toEqual({ x: 160, y: 120, width: 402, height: 312 });

      const acpNodes = collectVisibleCardNodes(
        resolveCardDescriptors([acp], { canvasId: 'default' }),
        overrides,
      );
      expect(acpNodes[0].box).toEqual({ x: 360, y: 140, width: 422, height: 352 });
    });

    it('renders all 4 resize handles (se first) and corner-positioned pill on WidgetCardFrame and AcpSessionCard', () => {
      const bundle = makeWidgetBundle('card.markup', { x: 200, y: 160, w: 360, h: 240 });
      const acp = makeAcpSession('acp-markup', { x: 320, y: 200, w: 400, h: 300 });
      const noop = () => {};

      const widgetHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(WidgetCardFrame, {
            bundle,
            widgetConfig: null,
            secretKeySet: new Set<string>(),
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            cardPointerEventsEnabled: true,
            isSelected: true,
            dragPreview: null,
            resizingPreview: { id: 'card.markup', corner: 'nw', x: 160, y: 120, w: 400, h: 280 },
            runningActionKey: null,
            lastActionOutcome: null,
            registerFrameRef: noop,
            onHoverWidget: noop,
            onShiftSelectPointerDown: noop,
            onDragStart: noop,
            onResizeStart: noop,
            onOpenConfig: noop,
            onTriggerAction: noop,
            onTriggerActionById: () => ({ ok: true }),
            onSandboxStateUpdate: noop,
            onRemixWidget: noop,
            onRemoveFromCanvas: noop,
            onExportWidget: noop,
            onDeleteWidget: noop,
          }),
        ),
      );

      const corners: ResizeCorner[] = ['se', 'nw', 'ne', 'sw'];
      const widgetCornerIndices = corners.map((c) =>
        widgetHtml.indexOf(`data-resize-corner="${c}" class="widget-resize-handle`),
      );
      expect(widgetCornerIndices.every((idx) => idx > 0)).toBe(true);
      expect(widgetCornerIndices[0]).toBeLessThan(widgetCornerIndices[1]);
      expect(widgetHtml).toContain('left:160px;top:120px;width:402px');
      expect(widgetHtml).toContain('widget-resize-pill widget-resize-pill-nw');
      expect(widgetHtml).toContain('400 × 280');

      const acpHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(AcpSessionCard, {
            session: acp,
            isSelected: false,
            dragPreview: null,
            resizingPreview: { id: 'acp-markup', corner: 'ne', x: 320, y: 160, w: 440, h: 340 },
            onShiftSelectPointerDown: noop,
            onDragStart: noop,
            onResizeStart: noop,
            onOpenFocus: noop,
            onDelete: noop,
            onSendPrompt: noop,
            onCancelTurn: noop,
            onRespondPermission: noop,
            onRemoveQueuedPrompt: noop,
          }),
        ),
      );

      const acpCornerIndices = corners.map((c) =>
        acpHtml.indexOf(`data-resize-corner="${c}" class="widget-resize-handle`),
      );
      expect(acpCornerIndices.every((idx) => idx > 0)).toBe(true);
      expect(acpCornerIndices[0]).toBeLessThan(acpCornerIndices[1]);
      expect(acpHtml).toContain('left:320px;top:160px;width:442px');
      expect(acpHtml).toContain('widget-resize-pill widget-resize-pill-ne');
      expect(acpHtml).toContain('440 × 340');
    });
  });
});
