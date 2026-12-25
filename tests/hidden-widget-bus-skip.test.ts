import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusEvent, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { createWidgetRuntimeStore } from '@features/widgets/model/widgetRuntimeStore';

const runLogicInSandboxMock = vi.fn();
const getRecentTopicEventsMock = vi.fn();

vi.mock('@features/widgets/sandbox/WorkerHost', () => ({
  runLogicInSandbox: (...args: unknown[]) => runLogicInSandboxMock(...args),
}));

vi.mock('@platform/api/widgets', () => ({
  getRecentTopicEvents: (...args: unknown[]) => getRecentTopicEventsMock(...args),
}));

import {
  replayLatestEventsForWidgets,
  widgetsBusHandlers,
} from '@features/widgets/busHandlers';

function makeLayout(widgetId: string, visible: boolean, canvasId = 'default'): CanvasLayoutItem {
  return {
    canvasId,
    widgetId,
    x: 0,
    y: 0,
    w: 320,
    h: 180,
    visible,
    zIndex: 1,
    pinned: false,
  };
}

function makeBundle(
  id: string,
  topics: string[],
  layout: CanvasLayoutItem | null,
  logicJs = 'export function onEvent(e, s) { return { ...s, last: e.payload }; }',
): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: 320, h: 180 },
        topics,
        sources: [],
        resolvers: [],
        permissions: { network: [], commands: [], resolvers: [] },
        configSchema: {},
        actions: [],
        notificationPresets: [],
        allowAiRead: true,
        defaultPinned: false,
      },
      logicJs,
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: null,
    layout,
    config: null,
    allowAiRead: true,
  };
}

function makeEvent(topic: string, payload: Record<string, unknown>, ts: number): BusEvent {
  return { topic, payload, ts, source: 'test' };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('hidden widget bus skip and visibility replay', () => {
  beforeEach(() => {
    runLogicInSandboxMock.mockReset();
    getRecentTopicEventsMock.mockReset();
  });

  it('skips runLogicInSandbox and persistWidgetState for visible=false widgets while updating visible widgets', async () => {
    runLogicInSandboxMock.mockImplementation(
      async (_code: string, event: BusEvent, prev: Record<string, unknown>) => ({
        ...prev,
        lastValue: (event.payload as Record<string, unknown>).value,
      }),
    );

    const hiddenBundle = makeBundle(
      'com.test.hidden',
      ['system.pulse'],
      makeLayout('com.test.hidden', false),
    );
    const visibleBundle = makeBundle(
      'com.test.visible',
      ['system.pulse'],
      makeLayout('com.test.visible', true),
    );
    const noLayoutBundle = makeBundle('com.test.no-layout', ['system.pulse'], null);

    const store = createWidgetRuntimeStore();
    const persistWidgetState = vi.fn();
    const emitPulseEvents = vi.fn();
    const setLastWidgetEvent = vi.fn();
    const setRecentTopicEvent = vi.fn();

    const event = makeEvent('system.pulse', { value: 42 }, 1000);

    // Recent topic cache still captures non-hub events even when listeners are hidden.
    widgetsBusHandlers.recordRecentNonHubTopic(event, {
      getBundles: () => [hiddenBundle, visibleBundle, noLayoutBundle],
      getConfigs: () => ({}),
      getLocale: () => 'zh-CN',
      widgetRuntimeStore: store,
      persistWidgetState,
      emitPulseEvents,
      setLastWidgetEvent,
      setRecentTopicEvent,
    });
    expect(setRecentTopicEvent).toHaveBeenCalledWith('system.pulse', event);

    const handled = widgetsBusHandlers['*'](event, {
      getBundles: () => [hiddenBundle, visibleBundle, noLayoutBundle],
      getConfigs: () => ({}),
      getLocale: () => 'zh-CN',
      widgetRuntimeStore: store,
      persistWidgetState,
      emitPulseEvents,
      setLastWidgetEvent,
    });
    expect(handled).toBe(true);
    expect(emitPulseEvents).toHaveBeenCalledWith([event]);

    await flushMicrotasks();

    // Hidden card must be skipped completely.
    expect(setLastWidgetEvent).not.toHaveBeenCalledWith('com.test.hidden', expect.anything());
    expect(persistWidgetState).not.toHaveBeenCalledWith('com.test.hidden', expect.anything());
    expect(store.getState('com.test.hidden')).toBeUndefined();

    // Visible card and card without explicit layout continue updating normally.
    expect(runLogicInSandboxMock).toHaveBeenCalledTimes(2);
    expect(setLastWidgetEvent).toHaveBeenCalledWith('com.test.visible', event);
    expect(setLastWidgetEvent).toHaveBeenCalledWith('com.test.no-layout', event);
    expect(store.getState('com.test.visible')).toEqual({ lastValue: 42 });
    expect(store.getState('com.test.no-layout')).toEqual({ lastValue: 42 });
    expect(persistWidgetState).toHaveBeenCalledWith('com.test.visible', { lastValue: 42 });
    expect(persistWidgetState).toHaveBeenCalledWith('com.test.no-layout', { lastValue: 42 });
  });

  it('replays latest topic events via getRecentTopicEvents when hidden widgets become visible', async () => {
    runLogicInSandboxMock.mockImplementation(
      async (_code: string, event: BusEvent, prev: Record<string, unknown>) => ({
        ...prev,
        [event.topic]: (event.payload as Record<string, unknown>).v,
      }),
    );

    const olderDisk = makeEvent('system.disk', { v: 'disk-1' }, 100);
    const newerDisk = makeEvent('system.disk', { v: 'disk-2' }, 200);
    const powerEvt = makeEvent('system.power', { v: 'ac-online' }, 300);
    getRecentTopicEventsMock.mockResolvedValue([olderDisk, powerEvt, newerDisk]);

    const restoredBundle = makeBundle(
      'com.test.disk-power',
      ['system.disk', 'system.power'],
      makeLayout('com.test.disk-power', true),
    );
    const staticBundle = makeBundle(
      'com.test.no-logic',
      ['system.ignored'],
      makeLayout('com.test.no-logic', true),
      '',
    );

    const store = createWidgetRuntimeStore();
    const persistWidgetState = vi.fn();
    const setLastWidgetEvent = vi.fn();
    const setRecentTopicEvent = vi.fn();

    await replayLatestEventsForWidgets({
      bundles: [restoredBundle, staticBundle],
      configs: {},
      locale: 'zh-CN',
      widgetRuntimeStore: store,
      persistWidgetState,
      setLastWidgetEvent,
      setRecentTopicEvent,
    });

    expect(getRecentTopicEventsMock).toHaveBeenCalledTimes(1);
    expect(getRecentTopicEventsMock).toHaveBeenCalledWith(['system.disk', 'system.power']);
    expect(setRecentTopicEvent).toHaveBeenCalledWith('system.disk', newerDisk);
    expect(setRecentTopicEvent).toHaveBeenCalledWith('system.power', powerEvt);
    expect(runLogicInSandboxMock).toHaveBeenCalledTimes(2);
    expect(setLastWidgetEvent).toHaveBeenLastCalledWith('com.test.disk-power', powerEvt);
    expect(store.getState('com.test.disk-power')).toEqual({
      'system.disk': 'disk-2',
      'system.power': 'ac-online',
    });
    expect(persistWidgetState).toHaveBeenLastCalledWith('com.test.disk-power', {
      'system.disk': 'disk-2',
      'system.power': 'ac-online',
    });
  });

  it('handles getRecentTopicEvents failure without throwing', async () => {
    getRecentTopicEventsMock.mockRejectedValue(new Error('offline'));
    const restoredBundle = makeBundle(
      'com.test.disk',
      ['system.disk'],
      makeLayout('com.test.disk', true),
    );
    const store = createWidgetRuntimeStore();
    const persistWidgetState = vi.fn();
    const setLastWidgetEvent = vi.fn();

    await expect(
      replayLatestEventsForWidgets({
        bundles: [restoredBundle],
        configs: {},
        locale: 'en-US',
        widgetRuntimeStore: store,
        persistWidgetState,
        setLastWidgetEvent,
      }),
    ).resolves.toBeUndefined();

    expect(runLogicInSandboxMock).not.toHaveBeenCalled();
    expect(persistWidgetState).not.toHaveBeenCalled();
  });
});
