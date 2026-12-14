import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App, getHudDragRegion } from '@app/App';
import { createAcpRuntimeStore } from '@features/agent';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { AppModals } from '@app/AppModals';
import { CanvasWorkspace } from '../src/app/workspace/CanvasWorkspace';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionCardRecord,
  type BusEvent,
  type CanvasLayoutItem,
  type WidgetBundle,
} from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { createAppCoordinator } from '@app/appCoordinator';
import { AppRuntimeProvider } from '@app/AppRuntimeProvider';
import { createPulseFeedStore } from '../src/features/widgets/model/pulseFeedStore';
import { createWidgetRuntimeStore } from '../src/features/widgets/model/widgetRuntimeStore';
import { THEMES } from '@shared/theme/tokens';

function makeWidgetBundle(
  id: string,
  layout: Partial<CanvasLayoutItem> = {},
): WidgetBundle & { layout: CanvasLayoutItem } {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: `Widget ${id}`,
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        topics: [`topic.${id}`],
        defaultSize: { w: 280, h: 180 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        configSchema: {},
      },
      logicJs: '',
      viewJs: undefined,
      viewHtml: undefined,
    },
    state: null,
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: 60,
      y: 80,
      w: 280,
      h: 180,
      visible: true,
      zIndex: 1,
      pinned: false,
      ...layout,
    },
    config: null,
    allowAiRead: true,
  };
}

function makeAcpSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-1',
    canvasId: 'default',
    title: 'Agent 1',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: null,
    model: 'claude-sonnet',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 300,
    w: 360,
    h: 400,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'running',
    lastError: null,
    modelId: 'claude-sonnet',
    availableModels: [],
    modelSwitchSupported: true,
    thoughtLevel: null,
    availableThoughtLevels: [],
    thoughtLevelSwitchSupported: false,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('Issue #194: External keyed runtime stores & AppCoordinator isolation', () => {
  it('isolates WidgetRuntimeStore per-ID subscriptions and keeps snapshots referentially stable', () => {
    const store = createWidgetRuntimeStore({
      'w-1': { title: 'Widget 1', value: 1 },
      'w-2': { title: 'Widget 2', value: 2 },
    });

    const w1Listener = vi.fn();
    const w2Listener = vi.fn();
    const globalListener = vi.fn();
    const unsub1 = store.subscribeWidget('w-1', w1Listener);
    const unsub2 = store.subscribeWidget('w-2', w2Listener);
    const unsubGlobal = store.subscribe(globalListener);

    const snap0 = store.getSnapshot();
    const nextW1 = { title: 'Widget 1', value: 42 };

    // Updating w-1 notifies ONLY w-1 (and global), NEVER w-2
    expect(store.setState('w-1', nextW1)).toBe(true);
    expect(w1Listener).toHaveBeenCalledTimes(1);
    expect(w2Listener).toHaveBeenCalledTimes(0);
    expect(globalListener).toHaveBeenCalledTimes(1);
    expect(store.getState('w-1')).toBe(nextW1);
    expect(store.getState('w-2')).toEqual({ title: 'Widget 2', value: 2 });
    expect(store.getSnapshot()).not.toBe(snap0);

    // Setting the exact same reference is a no-op
    const snap1 = store.getSnapshot();
    expect(store.setState('w-1', nextW1)).toBe(false);
    expect(w1Listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(snap1);

    // mergeStates seeds missing keys without overwriting live state
    const added = store.mergeStates({
      'w-1': { title: 'Stale', value: 0 },
      'w-3': { title: 'Widget 3', value: 3 },
    });
    expect(added).toEqual(['w-3']);
    expect(store.getState('w-1')).toBe(nextW1);
    expect(store.getState('w-3')).toEqual({ title: 'Widget 3', value: 3 });
    expect(w1Listener).toHaveBeenCalledTimes(1);
    expect(w2Listener).toHaveBeenCalledTimes(0);

    // deleteState notifies only the deleted key
    expect(store.deleteState('w-2')).toBe(true);
    expect(w2Listener).toHaveBeenCalledTimes(1);
    expect(w1Listener).toHaveBeenCalledTimes(1);
    expect(store.getState('w-2')).toBeUndefined();

    unsub1();
    unsub2();
    unsubGlobal();
  });

  it('isolates AcpRuntimeStore per-session subscriptions and keeps status channel silent during streaming deltas', () => {
    const initial1 = createInitialAcpRuntimeState('running');
    const initial2 = createInitialAcpRuntimeState('idle');
    const initialDrawer = createInitialAcpRuntimeState('idle');

    const store = createAcpRuntimeStore({
      'acp-1': initial1,
      'acp-2': initial2,
      [ACP_DRAWER_SESSION_ID]: initialDrawer,
    });

    const acp1Listener = vi.fn();
    const acp2Listener = vi.fn();
    const drawerListener = vi.fn();
    const statusListener = vi.fn();

    const unsub1 = store.subscribeSession('acp-1', acp1Listener);
    const unsub2 = store.subscribeSession('acp-2', acp2Listener);
    const unsubDrawer = store.subscribeSession(ACP_DRAWER_SESSION_ID, drawerListener);
    const unsubStatus = store.subscribeStatus(statusListener);

    const initialStatusVersion = store.getStatusVersion();

    // Stream 20 text/thought/tool chunks to acp-1 -> ONLY acp-1 fires; acp-2, drawer, and status stay at 0
    let cur = initial1;
    for (let i = 0; i < 20; i += 1) {
      cur = reduceAcpEvent(cur, {
        sessionId: 'acp-1',
        kind: i % 3 === 0 ? 'thoughtChunk' : 'textChunk',
        text: `chunk-${i} `,
        ts: 1000 + i,
      });
      store.batchSet([['acp-1', cur]]);
    }

    expect(acp1Listener).toHaveBeenCalledTimes(20);
    expect(acp2Listener).toHaveBeenCalledTimes(0);
    expect(drawerListener).toHaveBeenCalledTimes(0);
    expect(statusListener).toHaveBeenCalledTimes(0);
    expect(store.getStatusVersion()).toBe(initialStatusVersion);

    // Transitioning acp-1 status running -> done notifies acp-1 and statusListener, still NEVER acp-2 or drawer
    const finished = reduceAcpEvent(cur, {
      sessionId: 'acp-1',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 2000,
    });
    store.set('acp-1', finished);

    expect(acp1Listener).toHaveBeenCalledTimes(21);
    expect(acp2Listener).toHaveBeenCalledTimes(0);
    expect(drawerListener).toHaveBeenCalledTimes(0);
    expect(statusListener).toHaveBeenCalledTimes(1);
    expect(store.getStatusVersion()).toBe(initialStatusVersion + 1);

    unsub1();
    unsub2();
    unsubDrawer();
    unsubStatus();
  });

  it('bounds PulseFeedStore history to 32 entries and clears cleanly', () => {
    const pulseStore = createPulseFeedStore();
    const listener = vi.fn();
    const unsub = pulseStore.subscribe(listener);

    const events: BusEvent[] = Array.from({ length: 40 }, (_, i) => ({
      topic: 'system.pulse',
      payload: { idx: i },
      ts: 1000 + i,
      source: 'test',
    }));
    pulseStore.emit(events);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(pulseStore.getSnapshot()).toHaveLength(32);
    expect(pulseStore.getSnapshot()[0]?.seq).toBe(9);
    expect(pulseStore.getSnapshot()[31]?.seq).toBe(40);

    pulseStore.clear();
    expect(pulseStore.getSnapshot()).toHaveLength(0);
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing already-empty store is a no-op
    pulseStore.clear();
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });

  it('routes typed events, commands, readers, and event caches cleanly via AppCoordinator', async () => {
    const coordinator = createAppCoordinator();
    const canvasSwitches: string[] = [];
    const deletedCanvases: string[] = [];
    const hiddenEvents = vi.fn();

    const offSwitch = coordinator.on('activeCanvasChanged', ({ nextCanvasId }) => {
      canvasSwitches.push(nextCanvasId);
    });
    const offDeleted = coordinator.on('canvasDeleted', ({ canvasId }) => {
      deletedCanvases.push(canvasId);
    });
    const offHidden = coordinator.on('windowHidden', hiddenEvents);

    coordinator.emit('activeCanvasChanged', { nextCanvasId: 'ops' });
    coordinator.emit('canvasDeleted', { canvasId: 'legacy' });
    coordinator.emit('windowHidden');

    expect(canvasSwitches).toEqual(['ops']);
    expect(deletedCanvases).toEqual(['legacy']);
    expect(hiddenEvents).toHaveBeenCalledTimes(1);

    offSwitch();
    offDeleted();
    offHidden();
    coordinator.emit('activeCanvasChanged', { nextCanvasId: 'ignored' });
    expect(canvasSwitches).toEqual(['ops']);

    // Unregistered preview route returns safe fallback
    expect(
      await coordinator.deliverPreviewAcpRoute({
        historyId: 'h1',
        ruleId: 'r1',
        ruleName: 'Rule',
        topic: 'alerts.test',
        targetSessionId: 'acp-1',
        renderedPrompt: 'hello',
        isTest: true,
        routedAt: 1000,
      }),
    ).toEqual({ ok: false, error: 'unavailable' });

    const unregisterRoute = coordinator.registerHandler('deliverPreviewAcpRoute', async () => ({
      ok: true,
      sessionLabel: 'Agent 1',
    }));
    expect(coordinator.hasHandler('deliverPreviewAcpRoute')).toBe(true);
    expect(
      await coordinator.deliverPreviewAcpRoute({
        historyId: 'h1',
        ruleId: 'r1',
        ruleName: 'Rule',
        topic: 'alerts.test',
        targetSessionId: 'acp-1',
        renderedPrompt: 'hello',
        isTest: true,
        routedAt: 1000,
      }),
    ).toEqual({ ok: true, sessionLabel: 'Agent 1' });
    unregisterRoute();
    expect(coordinator.hasHandler('deliverPreviewAcpRoute')).toBe(false);

    // State readers & shared event caches
    const sampleSession = makeAcpSession();
    const unregisterReader = coordinator.registerAcpSessionsReader(() => [sampleSession]);
    expect(coordinator.getAcpSessions()).toEqual([sampleSession]);
    unregisterReader();
    expect(coordinator.getAcpSessions()).toEqual([]);

    const sampleEvt: BusEvent = {
      topic: 'system.pulse',
      payload: { value: 77 },
      ts: 5000,
      source: 'test',
    };
    coordinator.setLastWidgetEvent('w-1', sampleEvt);
    coordinator.setRecentTopicEvent('system.pulse', sampleEvt);
    expect(coordinator.getLastWidgetEvent('w-1')).toBe(sampleEvt);
    expect(coordinator.getRecentTopicEvent('system.pulse')).toBe(sampleEvt);
    expect(coordinator.getAllRecentTopicEvents()).toEqual([sampleEvt]);
  });

  it('hydrates HybridCanvas cards directly from external stores without states/acpRuntimeById props', () => {
    const widgetRuntimeStore = createWidgetRuntimeStore({
      'w-1': { title: 'Store Card 1', badge: 'LIVE-W1' },
      'w-2': { title: 'Store Card 2', badge: 'LIVE-W2' },
    });
    const acp1Runtime = reduceAcpEvent(createInitialAcpRuntimeState('running'), {
      sessionId: 'acp-1',
      kind: 'textChunk',
      text: 'Hello from external ACP store',
      ts: 1200,
    });
    const acpRuntimeStore = createAcpRuntimeStore({
      'acp-1': acp1Runtime,
    });

    const html = renderToStaticMarkup(
      React.createElement(
        AppRuntimeProvider,
        {
          stores: {
            widgetRuntimeStore,
            acpRuntimeStore,
          },
          children: React.createElement(
            I18nProvider,
            { locale: 'en-US' },
            React.createElement(HybridCanvas, {
              activeCanvasId: 'default',
              bundles: [makeWidgetBundle('w-1'), makeWidgetBundle('w-2', { x: 400 })],
              acpSessions: [makeAcpSession({ sessionId: 'acp-1' })],
              tokens: THEMES.obsidian,
              viewport: { offsetX: 0, offsetY: 0, scale: 1 },
              spaceHeld: false,
              windowHidden: false,
              lowPower: false,
              runningActionKey: null,
              lastActionOutcome: null,
              onViewportChange: vi.fn(),
              onChangeMarqueeMode: vi.fn(),
              onSpaceHeldChange: vi.fn(),
              onLayoutChange: vi.fn(),
              onOpenConfig: vi.fn(),
              onTriggerAction: vi.fn(),
              onTriggerActionById: vi.fn(() => ({ ok: true })),
              onSandboxStateUpdate: vi.fn(),
              onRemixWidget: vi.fn(),
              onRemoveFromCanvas: vi.fn(),
              onExportWidget: vi.fn(),
              onDeleteWidget: vi.fn(),
            }),
          ),
        },
      ),
    );

    expect(html).toContain('LIVE-W1');
    expect(html).toContain('LIVE-W2');
    expect(html).toContain('Hello from external ACP store');
  });

  it('keeps src/app/App.tsx <= 220 lines, free of circular Ref bridges, and preserves exports & shell markup', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/App.tsx'), 'utf8');
    const lineCount = appSrc.split('\n').length;
    expect(lineCount).toBeLessThanOrEqual(220);

    const forbiddenCircularRefs = [
      'onActiveCanvasChangeRef',
      'onWindowHiddenRef',
      'dispatchEventsRef',
      'emitPulseEventsRef',
      'onExecuteAiActionRef',
      'onApplyAcpLayoutsRef',
      'onCanvasDeletedRef',
      'deliverPreviewAcpRouteRef',
      'closeNotificationCenterRef',
      'lastEventsRef',
      'recentTopicEventsRef',
    ];
    for (const refName of forbiddenCircularRefs) {
      expect(appSrc).not.toContain(refName);
    }

    // CanvasWorkspace and AppModals are memoized context consumers without massive prop drilling
    const memoType = Symbol.for('react.memo');
    expect((CanvasWorkspace as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AppModals as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);

    // Public exports and full App SSR markup remain intact
    expect(typeof App).toBe('function');
    expect(getHudDragRegion(null)).toBe('deep');
    expect(getHudDragRegion('left')).toBe('false');

    const html = renderToStaticMarkup(
      React.createElement(App, {
        initialActiveEdge: null,
        initialFramelessGlass: false,
      }),
    );
    expect(html).toContain('data-edge-mode="standard"');
    expect(html).toContain('data-testid="hud-hitl-trigger"');
    expect(html).toContain('class="hybrid-canvas-root');
    expect(html).toContain('class="bottom-dock');
  });
});
