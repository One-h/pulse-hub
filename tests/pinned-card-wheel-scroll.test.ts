import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasLayoutItem } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';
import { CanvasStage } from '../src/features/canvas/components/CanvasStage';
import {
  createWheelGestureLockState,
  resolveWheelGestureLock,
  WHEEL_GESTURE_IDLE_MS,
  type WheelGestureLockState,
} from '../src/features/canvas/engine/wheelGestureLock';
import type { WebKitGestureState } from '../src/features/canvas/gestures/types';
import {
  isPinnedCardWheelTarget,
  useWheelAndPinchZoom,
} from '../src/features/canvas/gestures/panZoom';
import {
  registerCardKind,
  type CardDescriptor,
  type CardRenderProps,
} from '../src/features/canvas/model/cardRegistry';

const effectCapture = vi.hoisted<{ fn: ((cb: () => void | (() => void)) => void) | null }>(() => ({
  fn: null,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useEffect: (cb: () => void | (() => void), deps?: React.DependencyList) => {
      if (effectCapture.fn) {
        effectCapture.fn(cb);
        return;
      }
      actual.useEffect(cb, deps);
    },
  };
});

class FakeElement implements EventTarget {
  readonly classes: Set<string>;
  readonly attrs: Record<string, string>;
  readonly parentElement: FakeElement | null;
  readonly style: {
    overflowY: string;
    overflowX: string;
  };
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;

  constructor(options: {
    classes?: string[];
    attrs?: Record<string, string>;
    parent?: FakeElement | null;
    overflowY?: string;
    overflowX?: string;
    scrollHeight?: number;
    clientHeight?: number;
    scrollTop?: number;
    scrollWidth?: number;
    clientWidth?: number;
    scrollLeft?: number;
  } = {}) {
    this.classes = new Set(options.classes ?? []);
    this.attrs = options.attrs ?? {};
    this.parentElement = options.parent ?? null;
    this.style = {
      overflowY: options.overflowY ?? 'visible',
      overflowX: options.overflowX ?? 'visible',
    };
    this.scrollHeight = options.scrollHeight ?? 200;
    this.clientHeight = options.clientHeight ?? 200;
    this.scrollTop = options.scrollTop ?? 0;
    this.scrollWidth = options.scrollWidth ?? 320;
    this.clientWidth = options.clientWidth ?? 320;
    this.scrollLeft = options.scrollLeft ?? 0;
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  matchesSelector(single: string): boolean {
    const trimmed = single.trim();
    if (trimmed === '.pinned-cards-layer') {
      return this.classes.has('pinned-cards-layer');
    }
    if (trimmed === '.widget-frame[data-pinned="true"]') {
      return this.classes.has('widget-frame') && this.attrs['data-pinned'] === 'true';
    }
    if (trimmed === '.widget-frame') {
      return this.classes.has('widget-frame');
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    const parts = selector.split(',');
    if (parts.some((part) => this.matchesSelector(part))) {
      return this;
    }
    let cur: FakeElement | null = this.parentElement;
    while (cur) {
      if (parts.some((part) => cur!.matchesSelector(part))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  addEventListener(): void {}

  removeEventListener(): void {}

  dispatchEvent(): boolean {
    return true;
  }
}

function makeDescriptor(id: string, kind: string, pinned: boolean): CardDescriptor {
  const layout: CanvasLayoutItem = {
    canvasId: 'default',
    widgetId: id,
    x: pinned ? 64 : 460,
    y: pinned ? 96 : 120,
    w: 360,
    h: 320,
    visible: true,
    zIndex: pinned ? 2 : 1,
    pinned,
  };
  return {
    id,
    kind,
    canvasId: 'default',
    layout,
    pinned,
    focusPriority: 0,
    box: { x: layout.x, y: layout.y, width: layout.w, height: layout.h },
    zoneBox: { x: layout.x, y: layout.y, width: layout.w, height: layout.h },
    chrome: { headerHeight: 34, actionBarHeight: 0, borderPx: 2 },
    preferredSize: { w: layout.w, h: layout.h },
    autoLayoutEligible: !pinned,
    isActive: false,
    topics: [],
    sourceTopics: [],
    minimapMeta: { title: id, tone: 'neutral' },
    semanticMeta: () => ({ title: id, tone: 'neutral' }),
    raw: { id, pinned },
  };
}

function createWheelHarness(options: { scale: number; spaceHeld?: boolean }) {
  const listeners = new Map<string, EventListener>();
  const rootEl = {
    classList: {
      add: vi.fn(),
      remove: vi.fn(),
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    addEventListener: (type: string, listener: EventListener) => {
      listeners.set(type, listener);
    },
    removeEventListener: (type: string) => {
      listeners.delete(type);
    },
  } as unknown as HTMLDivElement;

  const wheelGestureLockRef = {
    current: createWheelGestureLockState() as WheelGestureLockState,
  };
  const spaceHeldRef = { current: Boolean(options.spaceHeld) };
  const viewportRef = { current: { offsetX: 0, offsetY: 0, scale: options.scale } };
  const cleanups: Array<() => void> = [];

  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('document', {
    body: {
      classList: {
        add: vi.fn(),
        remove: vi.fn(),
      },
    },
  });
  vi.stubGlobal('window', {
    scrollX: 0,
    scrollY: 0,
    getComputedStyle: (el: FakeElement) => el.style,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame: vi.fn(),
  });

  effectCapture.fn = (cb) => {
    const cleanup = cb();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  };

  try {
    useWheelAndPinchZoom({
      rootRef: { current: rootEl },
      cardFrameRefs: { current: new Map() },
      webkitGestureStateRef: {
        current: { active: false, lastScale: 1, lastTs: 0 } as WebKitGestureState,
      },
      wheelGestureLockRef,
      viewportRef,
      viewportSizeRef: { current: { width: 1280, height: 800 } },
      rightReservedWidthRef: { current: 0 },
      activeEdgeRef: { current: null },
      isEdgeAdaptedRef: { current: false },
      cardsRef: { current: [] },
      spaceHeldRef,
      onViewportChangeRef: { current: vi.fn() },
    });
  } finally {
    effectCapture.fn = null;
  }

  const handleWheel = listeners.get('wheel') as (event: WheelEvent) => void;
  if (!handleWheel) {
    throw new Error('wheel listener was not registered by useWheelAndPinchZoom');
  }

  const dispatchWheel = (
    target: FakeElement,
    init: { deltaX?: number; deltaY: number; clientX?: number; clientY?: number; ctrlKey?: boolean },
  ) => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    handleWheel({
      target,
      deltaX: init.deltaX ?? 0,
      deltaY: init.deltaY,
      deltaMode: 0,
      clientX: init.clientX ?? 220,
      clientY: init.clientY ?? 260,
      ctrlKey: init.ctrlKey ?? false,
      metaKey: false,
      preventDefault,
      stopPropagation,
    } as unknown as WheelEvent);
    return {
      preventDefault,
      stopPropagation,
      owner: wheelGestureLockRef.current.owner,
      ownerCardId: wheelGestureLockRef.current.ownerCardId,
    };
  };

  return {
    spaceHeldRef,
    dispatchWheel,
    dispose: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

function makeScrollableCardSubtree(options: {
  cardId: string;
  pinned: boolean;
  inPinnedLayer: boolean;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
}) {
  const layer = new FakeElement({
    classes: [options.inPinnedLayer ? 'pinned-cards-layer' : 'hybrid-canvas-stage'],
  });
  const frame = new FakeElement({
    classes: ['widget-frame'],
    attrs: {
      'data-widget-id': options.cardId,
      'data-pinned': options.pinned ? 'true' : 'false',
    },
    parent: layer,
  });
  const scrollBody = new FakeElement({
    classes: ['schema-card-body'],
    parent: frame,
    overflowY: 'auto',
    overflowX: 'hidden',
    scrollHeight: options.scrollHeight ?? 900,
    clientHeight: options.clientHeight ?? 260,
    scrollTop: options.scrollTop ?? 0,
  });
  const leaf = new FakeElement({
    classes: ['md-paragraph'],
    parent: scrollBody,
  });
  return { layer, frame, scrollBody, leaf };
}

describe('L1: Pinned card wheel scrolling below 75% canvas zoom (Issue #463)', () => {
  afterEach(() => {
    effectCapture.fn = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('detects pinned card targets via .pinned-cards-layer or .widget-frame[data-pinned="true"]', () => {
    vi.stubGlobal('Element', FakeElement);

    const pinnedInLayer = makeScrollableCardSubtree({
      cardId: 'pinned-in-layer',
      pinned: true,
      inPinnedLayer: true,
    });
    const pinnedByAttr = makeScrollableCardSubtree({
      cardId: 'pinned-by-attr',
      pinned: true,
      inPinnedLayer: false,
    });
    const stageCard = makeScrollableCardSubtree({
      cardId: 'stage-card',
      pinned: false,
      inPinnedLayer: false,
    });
    const emptyStage = new FakeElement({ classes: ['hybrid-canvas-stage'] });

    expect(isPinnedCardWheelTarget(pinnedInLayer.leaf)).toBe(true);
    expect(isPinnedCardWheelTarget(pinnedInLayer.frame)).toBe(true);
    expect(isPinnedCardWheelTarget(pinnedByAttr.leaf)).toBe(true);
    expect(isPinnedCardWheelTarget(stageCard.leaf)).toBe(false);
    expect(isPinnedCardWheelTarget(emptyStage)).toBe(false);
    expect(isPinnedCardWheelTarget(null)).toBe(false);
    expect(isPinnedCardWheelTarget({} as EventTarget)).toBe(false);
  });

  it('allows pinned card scroll at 0.44x zoom while preserving pass-through for unpinned cards and Space-pan', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const harness = createWheelHarness({ scale: 0.44 });
    try {
      const pinned = makeScrollableCardSubtree({
        cardId: 'pinned-md-1',
        pinned: true,
        inPinnedLayer: true,
        scrollTop: 0,
      });
      const stage = makeScrollableCardSubtree({
        cardId: 'stage-md-1',
        pinned: false,
        inPinnedLayer: false,
        scrollTop: 0,
      });

      const pinnedEffectiveScale = isPinnedCardWheelTarget(pinned.leaf) ? 1 : 0.44;
      const stageEffectiveScale = isPinnedCardWheelTarget(stage.leaf) ? 1 : 0.44;
      expect(
        resolveWheelGestureLock(createWheelGestureLockState(), {
          nowMs: 10_000,
          clientX: 200,
          clientY: 220,
          isZoomGesture: false,
          spaceHeld: false,
          canvasScale: pinnedEffectiveScale,
          targetCardId: 'pinned-md-1',
        }).owner,
      ).toBe('card');
      expect(
        resolveWheelGestureLock(createWheelGestureLockState(), {
          nowMs: 10_000,
          clientX: 600,
          clientY: 220,
          isZoomGesture: false,
          spaceHeld: false,
          canvasScale: stageEffectiveScale,
          targetCardId: 'stage-md-1',
        }).owner,
      ).toBe('canvas');

      // Real handleNativeWheel execution: pinned card owns wheel & is NOT prevented at 0.44x
      const pinnedScrollRes = harness.dispatchWheel(pinned.leaf, {
        deltaY: 120,
        clientX: 200,
        clientY: 220,
      });
      expect(pinnedScrollRes.owner).toBe('card');
      expect(pinnedScrollRes.ownerCardId).toBe('pinned-md-1');
      expect(pinnedScrollRes.preventDefault).not.toHaveBeenCalled();

      // Same-round tail at bottom boundary stays locked to 'card' and swallows inertia
      pinned.scrollBody.scrollTop = 640;
      vi.setSystemTime(10_060);
      const pinnedInertiaAtBottom = harness.dispatchWheel(pinned.leaf, {
        deltaY: 80,
        clientX: 200,
        clientY: 220,
      });
      expect(pinnedInertiaAtBottom.owner).toBe('card');
      expect(pinnedInertiaAtBottom.preventDefault).toHaveBeenCalledTimes(1);

      // After idle timeout > 220ms at bottom boundary, wheel releases back to 'canvas'
      vi.setSystemTime(10_060 + WHEEL_GESTURE_IDLE_MS + 20);
      const pinnedReleaseAtBottom = harness.dispatchWheel(pinned.leaf, {
        deltaY: 80,
        clientX: 200,
        clientY: 220,
      });
      expect(pinnedReleaseAtBottom.owner).toBe('canvas');
      expect(pinnedReleaseAtBottom.preventDefault).toHaveBeenCalledTimes(1);

      // Unpinned stage card still passes through to 'canvas' at 0.44x even with scroll room
      vi.setSystemTime(11_000);
      const stageScrollRes = harness.dispatchWheel(stage.leaf, {
        deltaY: 120,
        clientX: 640,
        clientY: 260,
      });
      expect(stageScrollRes.owner).toBe('canvas');
      expect(stageScrollRes.preventDefault).toHaveBeenCalledTimes(1);

      // Space-pan keeps highest priority even over a scrollable pinned card
      pinned.scrollBody.scrollTop = 100;
      harness.spaceHeldRef.current = true;
      vi.setSystemTime(11_500);
      const spaceOverPinned = harness.dispatchWheel(pinned.leaf, {
        deltaY: 120,
        clientX: 200,
        clientY: 220,
      });
      expect(spaceOverPinned.owner).toBe('canvas');
      expect(spaceOverPinned.preventDefault).toHaveBeenCalledTimes(1);
    } finally {
      harness.dispose();
    }
  });

  it('passes isCanvasZoomPassThrough === false to pinned cards and true to stage cards below 0.75x in CanvasStage', () => {
    const testKind = 'test-issue-463-zoom-pass-through';
    const captured = new Map<
      string,
      { isCanvasZoomPassThrough: boolean; zoomLod: CardRenderProps['zoomLod'] }
    >();

    const unregister = registerCardKind({
      kind: testKind,
      matches: (item): item is { id: string; pinned: boolean } =>
        Boolean(item && typeof item === 'object' && 'id' in item && 'pinned' in item),
      getId: (item) => item.id,
      getLayout: (item) => ({
        canvasId: 'default',
        widgetId: item.id,
        x: 80,
        y: 80,
        w: 320,
        h: 220,
        visible: true,
        zIndex: 1,
        pinned: item.pinned,
      }),
      measure: () => ({ x: 80, y: 80, width: 320, height: 220 }),
      zoneBox: () => ({ x: 80, y: 80, width: 320, height: 220 }),
      minimap: (item) => ({ title: item.id, tone: 'neutral' }),
      semantic: (item) => ({ title: item.id, tone: 'neutral' }),
      render: (props) => {
        captured.set(props.descriptor.id, {
          isCanvasZoomPassThrough: props.isCanvasZoomPassThrough,
          zoomLod: props.zoomLod,
        });
        return React.createElement('div', {
          'data-test-card': props.descriptor.id,
          'data-pass-through': String(props.isCanvasZoomPassThrough),
        });
      },
    });

    try {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(CanvasStage, {
            activeCanvasId: 'default',
            cards: [
              makeDescriptor('pinned-card', testKind, true),
              makeDescriptor('stage-card', testKind, false),
            ],
            tokens: THEMES.obsidian,
            viewport: { offsetX: 0, offsetY: 0, scale: 0.44 },
            spaceHeld: false,
            windowHidden: false,
            onViewportChange: vi.fn(),
            onChangeMarqueeMode: vi.fn(),
            onSpaceHeldChange: vi.fn(),
            onLayoutChange: vi.fn(),
          }),
        ),
      );

      expect(html).toContain('data-test-card="pinned-card"');
      expect(html).toContain('data-test-card="stage-card"');
      expect(captured.get('pinned-card')).toEqual({
        isCanvasZoomPassThrough: false,
        zoomLod: 'detail',
      });
      expect(captured.get('stage-card')).toEqual({
        isCanvasZoomPassThrough: true,
        zoomLod: 'summary',
      });
    } finally {
      unregister();
    }
  });
});
