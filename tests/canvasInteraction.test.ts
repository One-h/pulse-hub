import { describe, expect, it } from 'vitest';
import {
  canElementConsumeWheel,
  clientPointToCanvas,
  clientRectToCanvasRect,
  computeGroupDragLayouts,
  deriveEffectiveInteractionMode,
  DRAG_THRESHOLD_PX,
  exceedsDragThreshold,
  findIntersectingWidgetIds,
  isEditableEventTarget,
  mergeMarqueeSelection,
  normalizeRect,
  rectsIntersect,
  resolveCanvasShortcut,
  resolveEmptySpacePointerGesture,
  shouldInterceptCardPointerForPan,
  toggleWidgetSelection,
  type DragItemSnapshot,
  type WidgetBounds,
} from '../src/features/canvas/engine/canvasInteraction';
import { snapToGrid, type ViewportState } from '../src/features/canvas/engine/Viewport';

describe('L1: Canvas Drag Threshold, Marquee Geometry & Group Displacement (Issue #19)', () => {
  it('enforces 3px pointer travel threshold before activating drag/pan/marquee', () => {
    expect(DRAG_THRESHOLD_PX).toBe(3);
    expect(exceedsDragThreshold(0, 0)).toBe(false);
    expect(exceedsDragThreshold(3, 0)).toBe(false);
    expect(exceedsDragThreshold(2, 2)).toBe(false); // hypot ≈ 2.83 <= 3
    expect(exceedsDragThreshold(-3, 0)).toBe(false);

    expect(exceedsDragThreshold(3.1, 0)).toBe(true);
    expect(exceedsDragThreshold(0, -4)).toBe(true);
    expect(exceedsDragThreshold(3, 1)).toBe(true); // hypot ≈ 3.16 > 3
  });

  it('normalizes reverse marquee drags and maps client rect into panned/zoomed canvas coordinates', () => {
    const screenRect = normalizeRect(520, 440, 220, 140);
    expect(screenRect).toEqual({ x: 220, y: 140, w: 300, h: 300 });

    const viewport: ViewportState = { offsetX: 100, offsetY: 50, scale: 1.5 };
    expect(clientPointToCanvas(250, 200, viewport)).toEqual({ x: 100, y: 100 });
    expect(clientRectToCanvasRect(screenRect, viewport, 20, 10)).toEqual({
      x: (220 - 20 - 100) / 1.5,
      y: (140 - 10 - 50) / 1.5,
      w: 200,
      h: 200,
    });
  });

  it('detects marquee intersection against multiple cards and ignores zero-area clicks', () => {
    const cards: WidgetBounds[] = [
      { id: 'cpu', rect: { x: 60, y: 100, w: 340, h: 230 } },
      { id: 'metrics', rect: { x: 440, y: 100, w: 300, h: 210 } },
      { id: 'docker', rect: { x: 820, y: 100, w: 320, h: 220 } },
      { id: 'logs', rect: { x: 60, y: 400, w: 340, h: 200 } },
    ];

    // Zero-area click point never matches
    expect(rectsIntersect({ x: 120, y: 150, w: 0, h: 0 }, cards[0].rect)).toBe(false);
    expect(findIntersectingWidgetIds({ x: 120, y: 150, w: 0, h: 0 }, cards)).toEqual([]);

    // Drag across top-left and second card partially, missing third & bottom cards
    const marquee1 = normalizeRect(380, 320, 460, 180);
    expect(findIntersectingWidgetIds(marquee1, cards)).toEqual(['cpu', 'metrics']);

    // Reverse drag covering all four cards
    const marqueeAll = normalizeRect(900, 450, 100, 120);
    expect(findIntersectingWidgetIds(marqueeAll, cards)).toEqual([
      'cpu',
      'metrics',
      'docker',
      'logs',
    ]);

    // Drag purely in empty gap between rows
    const marqueeGap = normalizeRect(100, 340, 700, 390);
    expect(findIntersectingWidgetIds(marqueeGap, cards)).toEqual([]);
  });

  it('supports Shift+click selection toggle and additive marquee merging without mutating input sets', () => {
    const initial = new Set(['cpu', 'metrics']);
    const added = toggleWidgetSelection(initial, 'docker');
    expect(Array.from(added)).toEqual(['cpu', 'metrics', 'docker']);
    expect(Array.from(initial)).toEqual(['cpu', 'metrics']);

    const removed = toggleWidgetSelection(added, 'metrics');
    expect(Array.from(removed)).toEqual(['cpu', 'docker']);

    expect(Array.from(mergeMarqueeSelection(initial, ['docker'], false))).toEqual(['docker']);
    expect(Array.from(mergeMarqueeSelection(initial, ['docker', 'metrics'], true))).toEqual([
      'cpu',
      'metrics',
      'docker',
    ]);
  });

  it('moves multi-card selection groups uniformly and snaps every card to the 20px grid', () => {
    const group: DragItemSnapshot[] = [
      { widgetId: 'cpu', origX: 60, origY: 100, w: 340, h: 200, zIndex: 1 },
      { widgetId: 'metrics', origX: 440, origY: 100, w: 300, h: 180, zIndex: 2 },
      { widgetId: 'docker', origX: 60, origY: 360, w: 320, h: 220, zIndex: 3 },
    ];

    // Smooth non-grid drag delta (+53, -31) -> snaps each card to 20px grid (+60, -40)
    const moved = computeGroupDragLayouts(group, 53, -31, 'default');
    expect(moved).toEqual([
      { canvasId: 'default', widgetId: 'cpu', x: 120, y: 60, w: 340, h: 200, visible: true, zIndex: 1 },
      { canvasId: 'default', widgetId: 'metrics', x: 500, y: 60, w: 300, h: 180, visible: true, zIndex: 2 },
      { canvasId: 'default', widgetId: 'docker', x: 120, y: 320, w: 320, h: 220, visible: true, zIndex: 3 },
    ]);

    // Relative distances stay identical after group snap
    expect(moved[1].x - moved[0].x).toBe(440 - 60);
    expect(moved[2].y - moved[0].y).toBe(360 - 100);
    for (const item of moved) {
      expect(Math.abs(item.x % 20)).toBe(0);
      expect(Math.abs(item.y % 20)).toBe(0);
    }

    // Normalizes -0 to 0 when snapping slightly negative coordinates
    expect(Object.is(snapToGrid(-4), 0)).toBe(true);
    const snappedZero = computeGroupDragLayouts(
      [{ widgetId: 'cpu', origX: 20, origY: 20, w: 300, h: 180, zIndex: 1 }],
      -24,
      -23,
      'focus',
    );
    expect(Object.is(snappedZero[0].x, 0)).toBe(true);
    expect(Object.is(snappedZero[0].y, 0)).toBe(true);
  });

  it('routes Space / Escape shortcuts, drops V/H mode split, and suppresses shortcuts in inputs or modals', () => {
    const canvasRootTarget = { tagName: 'DIV', isContentEditable: false };

    // V / H mutually-exclusive Select/Pan mode shortcuts are removed
    expect(resolveCanvasShortcut({ key: 'v', code: 'KeyV' }, canvasRootTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: 'H', code: 'KeyH' }, canvasRootTarget)).toBeNull();

    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, canvasRootTarget)).toEqual({
      type: 'space-pan',
    });
    expect(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, canvasRootTarget)).toEqual({
      type: 'exit-marquee-and-clear',
    });

    // Modifier chords, IME composition, and key repeats are ignored except Space hold
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space', metaKey: true }, canvasRootTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: 'Escape', code: 'Escape', ctrlKey: true }, canvasRootTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space', altKey: true }, canvasRootTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space', isComposing: true }, canvasRootTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space', repeat: true }, canvasRootTarget)).toEqual({
      type: 'space-pan',
    });

    // Editable inputs & overlays never trigger canvas shortcuts
    const inputTarget = { tagName: 'INPUT' };
    const textareaTarget = { tagName: 'TEXTAREA' };
    const selectTarget = { tagName: 'SELECT' };
    const editableDiv = { tagName: 'DIV', isContentEditable: true };
    const modalTarget = {
      tagName: 'BUTTON',
      closest: (selector: string) => (selector.includes('.modal-backdrop') ? {} : null),
    };

    expect(isEditableEventTarget(inputTarget)).toBe(true);
    expect(isEditableEventTarget(textareaTarget)).toBe(true);
    expect(isEditableEventTarget(selectTarget)).toBe(true);
    expect(isEditableEventTarget(editableDiv)).toBe(true);
    expect(isEditableEventTarget(canvasRootTarget)).toBe(false);

    expect(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, inputTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, textareaTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, selectTarget)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, editableDiv)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, modalTarget)).toBeNull();
  });

  it('resolves unified default pan, Shift/toggle marquee, Space/middle card pan overrides, and inner card scroll', () => {
    expect(deriveEffectiveInteractionMode(false, false)).toBe('default');
    expect(deriveEffectiveInteractionMode(true, false)).toBe('marquee');
    expect(deriveEffectiveInteractionMode(false, true)).toBe('space-pan');
    expect(deriveEffectiveInteractionMode(true, true)).toBe('space-pan');

    // Default mode: empty-space left drag pans directly and empty click clears selection
    expect(
      resolveEmptySpacePointerGesture({
        button: 0,
        shiftKey: false,
        spaceHeld: false,
        marqueeMode: false,
      }),
    ).toEqual({
      kind: 'pan',
      clearSelectionOnClick: true,
      additiveMarquee: false,
    });

    // Default mode + Shift: starts additive marquee selection
    expect(
      resolveEmptySpacePointerGesture({
        button: 0,
        shiftKey: true,
        spaceHeld: false,
        marqueeMode: false,
      }),
    ).toEqual({
      kind: 'marquee',
      clearSelectionOnClick: false,
      additiveMarquee: true,
    });

    // Optional marquee toggle: starts marquee selection without Shift
    expect(
      resolveEmptySpacePointerGesture({
        button: 0,
        shiftKey: false,
        spaceHeld: false,
        marqueeMode: true,
      }),
    ).toEqual({
      kind: 'marquee',
      clearSelectionOnClick: false,
      additiveMarquee: false,
    });

    // Space override and middle-mouse button always pan without clearing selection on click
    expect(
      resolveEmptySpacePointerGesture({
        button: 0,
        shiftKey: true,
        spaceHeld: true,
        marqueeMode: true,
      }),
    ).toEqual({
      kind: 'pan',
      clearSelectionOnClick: false,
      additiveMarquee: false,
    });
    expect(
      resolveEmptySpacePointerGesture({
        button: 1,
        shiftKey: false,
        spaceHeld: false,
        marqueeMode: true,
      }),
    ).toEqual({
      kind: 'pan',
      clearSelectionOnClick: false,
      additiveMarquee: false,
    });
    expect(
      resolveEmptySpacePointerGesture({
        button: 2,
        shiftKey: false,
        spaceHeld: false,
        marqueeMode: false,
      }),
    ).toBeNull();

    // Cards stay interactive on normal left-click, overridden only by Space+left or middle-mouse
    expect(shouldInterceptCardPointerForPan({ button: 0, spaceHeld: false })).toBe(false);
    expect(shouldInterceptCardPointerForPan({ button: 0, spaceHeld: true })).toBe(true);
    expect(shouldInterceptCardPointerForPan({ button: 1, spaceHeld: false })).toBe(true);

    // Wheel yields to scrollable card containers with overflow while zooming otherwise
    expect(
      canElementConsumeWheel(
        {
          overflowY: 'auto',
          overflowX: 'hidden',
          scrollHeight: 400,
          clientHeight: 200,
          scrollTop: 0,
          scrollWidth: 300,
          clientWidth: 300,
          scrollLeft: 0,
        },
        0,
        40,
      ),
    ).toBe(true);
    expect(
      canElementConsumeWheel(
        {
          overflowY: 'auto',
          overflowX: 'hidden',
          scrollHeight: 200,
          clientHeight: 200,
          scrollTop: 0,
          scrollWidth: 300,
          clientWidth: 300,
          scrollLeft: 0,
        },
        0,
        40,
      ),
    ).toBe(false);
    expect(
      canElementConsumeWheel(
        {
          overflowY: 'auto',
          overflowX: 'hidden',
          scrollHeight: 400,
          clientHeight: 200,
          scrollTop: 0,
          scrollWidth: 300,
          clientWidth: 300,
          scrollLeft: 0,
        },
        0,
        -40,
        true,
      ),
    ).toBe(false);
  });
});
