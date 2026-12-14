import { afterEach, describe, expect, it } from 'vitest';
import {
  loadPreviewBundles,
  loadPreviewCanvases,
  loadPreviewLayoutsByCanvas,
  savePreviewCanvases,
  savePreviewLayout,
} from '@platform/preview/browserPreview';
import { previewUpsertCanvasLayoutMap as upsertCanvasLayoutMap } from '@platform/preview/previewHelpers';
import {
  CanvasSyncCoordinator,
  createUniquePreviewCanvasId,
  isLayoutVisibleOnCanvas,
  removeWidgetFromAllCanvases,
  removeWidgetFromCanvasLayoutMap,
} from '../src/features/canvas/engine/canvasSync';
import {
  clearStaleCanvasLayouts,
  projectBundlesForCanvas,
} from '../src/features/widgets/model/widgetHelpers';
import { DEMO_CANVASES, DEMO_LAYOUTS_BY_CANVAS } from '@platform/preview/previewData';
import type { CanvasInfo, CanvasLayoutItem, DesktopSettings, WidgetBundle } from '@contracts';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';

function makeBundle(id: string, layout: CanvasLayoutItem | null = null): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: 300, h: 180 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
      },
      logicJs: null,
      viewJs: 'export function render() { return false; }',
    },
    layout,
    state: null,
    config: null,
    allowAiRead: true,
  };
}

function makeLayout(canvasId: string, widgetId: string, x = 60): CanvasLayoutItem {
  return {
    canvasId,
    widgetId,
    x,
    y: 90,
    w: 320,
    h: 190,
    visible: true,
    zIndex: 1,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('L1: Canvas Sync Coordinator & Stale-Card Prevention (Issue #22)', () => {
  it('immediately clears previous canvas layouts and rejects stale hub.canvas.updated loads after creating a new canvas', async () => {
    const coordinator = new CanvasSyncCoordinator('default');
    const defaultBundles = [
      makeBundle('com.pulsehub.pulse-radar', makeLayout('default', 'com.pulsehub.pulse-radar')),
      makeBundle('com.pulsehub.service-metrics', makeLayout('default', 'com.pulsehub.service-metrics')),
    ];

    // Simulate WS hub.canvas.updated arriving right before switch completes and starting a slow load on 'default'
    const wsLoadBeforeSwitch = coordinator.beginLoadWidgets();
    expect(wsLoadBeforeSwitch.targetCanvasId).toBe('default');
    const defaultFetch = createDeferred<WidgetBundle[]>();

    // User creates 'canvas-2344' and begins switching synchronously (before React useEffect would flush)
    const createdId = 'canvas-2344';
    const switchSeq = coordinator.beginSwitchCanvas(createdId);
    expect(coordinator.getActiveCanvasId()).toBe(createdId);

    // UI immediately strips stale 'default' layouts so 0 cards render right away
    let renderedBundles = clearStaleCanvasLayouts(defaultBundles, createdId);
    expect(renderedBundles.filter((b) => isLayoutVisibleOnCanvas(b.layout, createdId))).toHaveLength(0);

    // Another hub.canvas.updated arrives calling loadWidgets() with no canvasId arg:
    // because activeCanvasId was synced immediately, it targets 'canvas-2344' (NOT 'default')
    const wsLoadAfterSwitch = coordinator.beginLoadWidgets();
    expect(wsLoadAfterSwitch.targetCanvasId).toBe(createdId);

    const newCanvasEmptyResult = [
      makeBundle('com.pulsehub.pulse-radar', null),
      makeBundle('com.pulsehub.service-metrics', null),
    ];

    // Switch finishes and loads the new empty canvas
    expect(coordinator.commitSwitchCanvas(switchSeq, createdId)).toBe(true);
    if (coordinator.shouldApplyWidgetsResult(wsLoadAfterSwitch.seq, wsLoadAfterSwitch.targetCanvasId)) {
      renderedBundles = newCanvasEmptyResult;
    }
    expect(renderedBundles.filter((b) => isLayoutVisibleOnCanvas(b.layout, createdId))).toHaveLength(0);

    // Now the slow earlier 'default' fetch resolves late -> MUST be discarded
    defaultFetch.resolve(defaultBundles);
    const staleList = await defaultFetch.promise;
    if (coordinator.shouldApplyWidgetsResult(wsLoadBeforeSwitch.seq, wsLoadBeforeSwitch.targetCanvasId)) {
      renderedBundles = staleList;
    }

    expect(coordinator.getActiveCanvasId()).toBe(createdId);
    expect(renderedBundles.filter((b) => isLayoutVisibleOnCanvas(b.layout, createdId))).toHaveLength(0);
    expect(renderedBundles.every((b) => b.layout === null)).toBe(true);
  });

  it('prevents out-of-order overwrites across rapid consecutive canvas switches (A -> B -> C)', async () => {
    const coordinator = new CanvasSyncCoordinator('default');
    const switchOrder: string[] = [];

    const switchBDeferred = createDeferred<DesktopSettings>();
    const switchCDeferred = createDeferred<DesktopSettings>();

    const seqB = coordinator.beginSwitchCanvas('focus');
    const reqB = coordinator.beginLoadWidgets('focus');
    const loadBDeferred = createDeferred<WidgetBundle[]>();
    const invokeB = coordinator.enqueueSwitch(seqB, async () => {
      switchOrder.push('focus');
      return switchBDeferred.promise;
    });

    // User immediately switches to 'ops' before 'focus' finishes
    const seqC = coordinator.beginSwitchCanvas('ops');
    const reqC = coordinator.beginLoadWidgets('ops');
    const loadCDeferred = createDeferred<WidgetBundle[]>();
    const invokeC = coordinator.enqueueSwitch(seqC, async () => {
      switchOrder.push('ops');
      return switchCDeferred.promise;
    });

    // Echoed external events from 'focus' must not revert activeCanvasId or load 'focus'
    expect(coordinator.shouldAcceptExternalCanvasSwitch('focus')).toBe(false);
    expect(
      coordinator.resolveEffectiveDesktopSettings({
        ...DEFAULT_DESKTOP_SETTINGS,
        activeCanvasId: 'focus',
      }).activeCanvasId,
    ).toBe('ops');

    // 'focus' switch resolves, but seqB was superseded -> skipped in serialized queue & commit ignored
    switchBDeferred.resolve({ ...DEFAULT_DESKTOP_SETTINGS, activeCanvasId: 'focus' });
    expect(await invokeB).toBeNull();
    expect(coordinator.commitSwitchCanvas(seqB, 'focus')).toBe(false);

    // 'ops' completes and its widgets load first
    switchCDeferred.resolve({ ...DEFAULT_DESKTOP_SETTINGS, activeCanvasId: 'ops' });
    const savedC = await invokeC;
    expect(savedC?.activeCanvasId).toBe('ops');
    expect(coordinator.commitSwitchCanvas(seqC, 'ops')).toBe(true);

    let activeBundles: WidgetBundle[] = [];
    const opsBundles = [makeBundle('w-ops', makeLayout('ops', 'w-ops'))];
    loadCDeferred.resolve(opsBundles);
    const resolvedOps = await loadCDeferred.promise;
    if (coordinator.shouldApplyWidgetsResult(reqC.seq, reqC.targetCanvasId)) {
      activeBundles = resolvedOps;
    }

    // Slower 'focus' widget fetch resolves last -> MUST be discarded
    loadBDeferred.resolve([makeBundle('w-focus', makeLayout('focus', 'w-focus'))]);
    const resolvedFocus = await loadBDeferred.promise;
    if (coordinator.shouldApplyWidgetsResult(reqB.seq, reqB.targetCanvasId)) {
      activeBundles = resolvedFocus;
    }

    expect(switchOrder).toEqual(['ops']);
    expect(coordinator.getActiveCanvasId()).toBe('ops');
    expect(activeBundles).toEqual(opsBundles);
  });

  it('guards loadCanvases against stale responses and preserves pending switches', () => {
    const coordinator = new CanvasSyncCoordinator('default');
    const staleListSeq = coordinator.beginLoadCanvases();
    const freshListSeq = coordinator.beginLoadCanvases();

    coordinator.beginSwitchCanvas('canvas-new');
    const staleCanvases: CanvasInfo[] = [{ id: 'default', name: '默认画布', sortOrder: 0 }];
    expect(coordinator.shouldApplyCanvasesResult(staleListSeq)).toBe(false);
    expect(coordinator.resolveMissingCanvasFallback(freshListSeq, staleCanvases)).toBeNull();

    // Once switch commits and fresh list genuinely lacks active canvas, fallback resolves to 'default'
    coordinator.commitSwitchCanvas(1, 'canvas-deleted');
    const latestSeq = coordinator.beginLoadCanvases();
    expect(coordinator.resolveMissingCanvasFallback(latestSeq, staleCanvases)).toBe('default');
  });

  it('rolls back failed switch only when no newer switch has superseded it', () => {
    const coordinator = new CanvasSyncCoordinator('default');
    const seq1 = coordinator.beginSwitchCanvas('broken');
    expect(coordinator.rollbackSwitchCanvas(seq1, 'default')).toBe(true);
    expect(coordinator.getActiveCanvasId()).toBe('default');

    const seq2 = coordinator.beginSwitchCanvas('broken-2');
    const seq3 = coordinator.beginSwitchCanvas('healthy');
    expect(coordinator.rollbackSwitchCanvas(seq2, 'default')).toBe(false);
    expect(coordinator.getActiveCanvasId()).toBe('healthy');
    expect(coordinator.commitSwitchCanvas(seq3, 'healthy')).toBe(true);
  });

  it('guards create_canvas auto-switch when superseded by another create or manual tab switch', () => {
    const coordinator = new CanvasSyncCoordinator('default');
    const c1 = coordinator.beginCreateCanvas();
    const c2 = coordinator.beginCreateCanvas();
    expect(coordinator.shouldSwitchToCreatedCanvas(c1.createSeq, c1.switchSeqAtStart)).toBe(false);
    expect(coordinator.shouldSwitchToCreatedCanvas(c2.createSeq, c2.switchSeqAtStart)).toBe(true);

    const c3 = coordinator.beginCreateCanvas();
    coordinator.beginSwitchCanvas('focus');
    expect(coordinator.shouldSwitchToCreatedCanvas(c3.createSeq, c3.switchSeqAtStart)).toBe(false);
  });
});

describe('L1: Preview Mode Bundles & Layout Sync Across Canvases', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('projects canvas-specific layouts synchronously and hides non-matching canvas cards', () => {
    const baseBundles = [
      makeBundle('com.pulsehub.pulse-radar', DEMO_LAYOUTS_BY_CANVAS.default[0]),
      makeBundle('com.pulsehub.service-metrics', DEMO_LAYOUTS_BY_CANVAS.default[1]),
    ];

    let layoutsByCanvas: Record<string, CanvasLayoutItem[]> = {
      ...DEMO_LAYOUTS_BY_CANVAS,
      'canvas-2344': [],
    };

    // Switch to new empty canvas -> 0 visible cards immediately
    const onNewCanvas = projectBundlesForCanvas(baseBundles, layoutsByCanvas, 'canvas-2344');
    expect(onNewCanvas.filter((b) => isLayoutVisibleOnCanvas(b.layout, 'canvas-2344'))).toHaveLength(0);
    expect(onNewCanvas.every((b) => b.layout === null)).toBe(true);

    // Add a card to the new canvas and verify 'default' and 'focus' remain isolated
    const addedItem = makeLayout('canvas-2344', 'com.pulsehub.pulse-radar', 140);
    layoutsByCanvas = upsertCanvasLayoutMap(layoutsByCanvas, addedItem);
    const updatedNew = projectBundlesForCanvas(onNewCanvas, layoutsByCanvas, 'canvas-2344');
    expect(updatedNew.filter((b) => isLayoutVisibleOnCanvas(b.layout, 'canvas-2344'))).toHaveLength(1);
    expect(updatedNew[0]?.layout?.x).toBe(140);

    const backToDefault = projectBundlesForCanvas(updatedNew, layoutsByCanvas, 'default');
    expect(backToDefault.filter((b) => isLayoutVisibleOnCanvas(b.layout, 'default'))).toHaveLength(2);
    expect(backToDefault[0]?.layout?.x).toBe(64);

    // Remove card from custom canvas & delete widget across all canvases
    layoutsByCanvas = removeWidgetFromCanvasLayoutMap(
      layoutsByCanvas,
      'canvas-2344',
      'com.pulsehub.pulse-radar',
    );
    expect(layoutsByCanvas['canvas-2344']).toEqual([]);

    layoutsByCanvas = removeWidgetFromAllCanvases(layoutsByCanvas, 'com.pulsehub.service-metrics');
    expect(layoutsByCanvas.default.map((l) => l.widgetId)).toEqual(['com.pulsehub.pulse-radar']);
  });

  it('generates unique preview canvas IDs even within the same millisecond', () => {
    const now = 1765000000000;
    const canvases: CanvasInfo[] = [...DEMO_CANVASES];
    const first = createUniquePreviewCanvasId(canvases, now);
    canvases.push({ id: first, name: 'C1', sortOrder: 2 });
    const second = createUniquePreviewCanvasId(canvases, now);
    expect(second).not.toBe(first);
  });

  it('keeps preview localStorage layouts isolated per canvas without leaking focus layouts into default', () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    };

    const customCanvases: CanvasInfo[] = [
      ...DEMO_CANVASES,
      { id: 'canvas-2344', name: '2344', sortOrder: 2 },
    ];
    savePreviewCanvases(customCanvases);
    expect(loadPreviewCanvases()).toEqual(customCanvases);

    // Dragging radar on 'focus' canvas must NOT overwrite 'default' radar coordinates
    savePreviewLayout({
      canvasId: 'focus',
      widgetId: 'com.pulsehub.pulse-radar',
      x: 320,
      y: 260,
      w: 360,
      h: 220,
      visible: true,
      zIndex: 1,
    });

    const layoutsByCanvas = loadPreviewLayoutsByCanvas();
    expect(layoutsByCanvas.focus?.[0]?.x).toBe(320);
    expect(layoutsByCanvas.default?.[0]?.x).toBe(64);
    expect(layoutsByCanvas['canvas-2344']).toBeUndefined();

    const defaultBundles = loadPreviewBundles();
    const radarOnDefault = defaultBundles.find(
      (b) => b.package.manifest.id === 'com.pulsehub.pulse-radar',
    );
    expect(radarOnDefault?.layout?.canvasId).toBe('default');
    expect(radarOnDefault?.layout?.x).toBe(64);
  });
});
