import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AcpSessionRuntimeState } from '@features/agent';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import {
  ACP_STREAM_BATCH_WINDOW_MS,
  AcpStreamRuntimeBatcher,
  isBatchableAcpStreamEvent,
} from '@features/agent/session/hooks/useAcpEventStream';
import { hasAcpRecordPatchChanges } from '@features/agent/session/hooks/useAcpSessions';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import type { AcpStreamEventPayload } from '@features/agent/timeline/model/acp-timeline/types';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import type { AcpSessionCardRecord, CanvasLayoutItem, WidgetBundle } from '@contracts';
import {
  CoalescedAsyncLoader,
  DEFAULT_HUB_SYNC_COALESCE_MS,
  createHubSystemEventDispatcher,
  dispatchHubSystemEvent,
} from '../src/app/useBusEvents';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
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
    y: 80,
    w: 360,
    h: 440,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'running',
    lastError: null,
    modelId: 'claude-sonnet',
    availableModels: [{ modelId: 'claude-sonnet', name: 'Claude Sonnet' }],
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
    state: {
      widgetId: id,
      state: { title: `Widget ${id}`, badge: 'ok' },
      updatedAt: 1000,
    },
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

afterEach(() => {
  vi.useRealTimers();
});

describe('Issue #192: ACP streaming frame batching & syncRecordState dirty check', () => {
  it('batches 50 textChunk deltas with zero character loss and converges React commits', () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    const rafCallbacks: Array<() => void> = [];
    const runtimeRef: Record<string, AcpSessionRuntimeState> = {
      'acp-1': createInitialAcpRuntimeState('running'),
    };
    const setRuntimeById = vi.fn((entries: ReadonlyMap<string, AcpSessionRuntimeState>) => {
      for (const [sid, state] of entries) {
        committedById[sid] = state;
      }
    });
    const committedById: Record<string, AcpSessionRuntimeState> = {};

    const batcher = new AcpStreamRuntimeBatcher(setRuntimeById, {
      batchWindowMs: ACP_STREAM_BATCH_WINDOW_MS,
      now: () => nowMs,
      requestFrame: (cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      },
      cancelFrame: () => {
        rafCallbacks.length = 0;
      },
      isHidden: () => false,
    });

    const sessionRecord = makeSession({ sessionId: 'acp-1', status: 'running', lastError: null });
    const setSessions = vi.fn();

    for (let i = 0; i < 50; i += 1) {
      const payload: AcpStreamEventPayload = {
        sessionId: 'acp-1',
        kind: 'textChunk',
        text: `[${i}]`,
        ts: nowMs + i,
      };
      const prev = runtimeRef['acp-1']!;
      const next = reduceAcpEvent(prev, payload);
      runtimeRef['acp-1'] = next;

      expect(isBatchableAcpStreamEvent(payload, prev, next, false)).toBe(true);
      batcher.enqueue('acp-1', next);

      // Even if syncRecordState were called with unchanged status/lastError, dirty check skips setSessions
      if (hasAcpRecordPatchChanges(sessionRecord, { status: next.status, lastError: next.lastError })) {
        setSessions();
      }
    }

    // Memory ref is immediately complete with all 50 chunks before the animation frame fires
    const expectedText = Array.from({ length: 50 }, (_, i) => `[${i}]`).join('');
    const assistantItem = runtimeRef['acp-1']!.items.find((item) => item.kind === 'assistant');
    expect(assistantItem?.kind === 'assistant' ? assistantItem.text : '').toBe(expectedText);

    // Zero React commits before RAF fires, and zero setSessions calls because status/lastError did not change
    expect(setRuntimeById).toHaveBeenCalledTimes(0);
    expect(setSessions).toHaveBeenCalledTimes(0);

    // Fire the single scheduled RAF -> commits all 50 chunks in 1 batch
    expect(rafCallbacks).toHaveLength(1);
    nowMs += 16;
    rafCallbacks.shift()!();

    expect(setRuntimeById).toHaveBeenCalledTimes(1);
    const committedItem = committedById['acp-1']?.items.find((item) => item.kind === 'assistant');
    expect(committedItem?.kind === 'assistant' ? committedItem.text : '').toBe(expectedText);

    // Sustained burst over 200ms (1 chunk every 5ms = 40 chunks) converges to <= 6 commits
    for (let i = 50; i < 90; i += 1) {
      nowMs += 5;
      vi.advanceTimersByTime(5);
      const prev = runtimeRef['acp-1']!;
      const next = reduceAcpEvent(prev, {
        sessionId: 'acp-1',
        kind: 'textChunk',
        text: `[${i}]`,
        ts: nowMs,
      });
      runtimeRef['acp-1'] = next;
      batcher.enqueue('acp-1', next);
    }
    nowMs += ACP_STREAM_BATCH_WINDOW_MS;
    vi.advanceTimersByTime(ACP_STREAM_BATCH_WINDOW_MS);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!();
    }

    // Total commits for 90 streaming chunks (50 synchronous + 40 over 200ms) is dramatically converged
    expect(setRuntimeById.mock.calls.length).toBeLessThanOrEqual(7);
    const finalText = committedById['acp-1']?.items.find((item) => item.kind === 'assistant');
    const fullExpected = Array.from({ length: 90 }, (_, i) => `[${i}]`).join('');
    expect(finalText?.kind === 'assistant' ? finalText.text : '').toBe(fullExpected);

    batcher.dispose();
  });

  it('immediately flushes pending deltas synchronously on critical state transition events', () => {
    const rafCallbacks: Array<() => void> = [];
    const cancelFrame = vi.fn(() => {
      rafCallbacks.length = 0;
    });
    const committedSnapshots: AcpSessionRuntimeState[] = [];
    const batcher = new AcpStreamRuntimeBatcher(
      (entries) => {
        const st = entries.get('acp-1');
        if (st) committedSnapshots.push(st);
      },
      {
        requestFrame: (cb) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        },
        cancelFrame,
        isHidden: () => false,
      },
    );

    const criticalEvents: AcpStreamEventPayload[] = [
      { sessionId: 'acp-1', kind: 'turnFinished', stopReason: 'end_turn', ts: 2000 },
      {
        sessionId: 'acp-1',
        kind: 'permissionRequest',
        requestId: 'req-1',
        title: 'Run shell',
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        ts: 2001,
      },
      { sessionId: 'acp-1', kind: 'error', message: 'Process crashed', ts: 2002 },
      { sessionId: 'acp-1', kind: 'userPrompt', text: 'Next turn', ts: 2003 },
      { sessionId: 'acp-1', kind: 'statusChanged', status: 'idle', ts: 2004 },
      {
        sessionId: 'acp-1',
        kind: 'queueUpdated',
        queuedPrompts: [{ id: 'q1', text: 'Queued item' }],
        ts: 2005,
      },
    ];

    for (const critical of criticalEvents) {
      let state = createInitialAcpRuntimeState('running');
      for (let i = 0; i < 10; i += 1) {
        const delta: AcpStreamEventPayload = {
          sessionId: 'acp-1',
          kind: 'textChunk',
          text: `d${i}`,
          ts: 1500 + i,
        };
        const next = reduceAcpEvent(state, delta);
        expect(isBatchableAcpStreamEvent(delta, state, next, false)).toBe(true);
        state = next;
        batcher.enqueue('acp-1', state);
      }

      const prevCount = committedSnapshots.length;
      const afterCritical = reduceAcpEvent(state, critical);
      expect(isBatchableAcpStreamEvent(critical, state, afterCritical, false)).toBe(false);

      batcher.flushNow('acp-1', afterCritical);
      // Must commit synchronously without waiting for RAF
      expect(committedSnapshots.length).toBe(prevCount + 1);
      const latest = committedSnapshots[committedSnapshots.length - 1]!;
      const assistant = latest.items.find((item) => item.kind === 'assistant');
      expect(assistant?.kind === 'assistant' ? assistant.text : '').toBe(
        'd0d1d2d3d4d5d6d7d8d9',
      );
      expect(latest.status).toBe(afterCritical.status);
    }

    expect(cancelFrame).toHaveBeenCalled();
    batcher.dispose();
  });

  it('dirty-checks AcpRecordPatch accurately to avoid redundant setSessions updates', () => {
    const rec = makeSession({
      status: 'running',
      lastError: null,
      modelId: 'claude-sonnet',
      permissionMode: 'ask',
      availableModels: [{ modelId: 'claude-sonnet', name: 'Claude Sonnet' }],
    });

    // Identical status / lastError / metadata -> no change
    expect(hasAcpRecordPatchChanges(rec, { status: 'running', lastError: null })).toBe(false);
    expect(
      hasAcpRecordPatchChanges(rec, {
        modelId: 'claude-sonnet',
        availableModels: [{ modelId: 'claude-sonnet', name: 'Claude Sonnet' }],
      }),
    ).toBe(false);
    expect(hasAcpRecordPatchChanges(rec, {})).toBe(false);

    // Real changes -> dirty
    expect(hasAcpRecordPatchChanges(rec, { status: 'done', lastError: null })).toBe(true);
    expect(hasAcpRecordPatchChanges(rec, { lastError: 'network failed' })).toBe(true);
    expect(hasAcpRecordPatchChanges(rec, { permissionMode: 'auto_session' })).toBe(true);
    expect(
      hasAcpRecordPatchChanges(rec, {
        availableModels: [
          { modelId: 'claude-sonnet', name: 'Claude Sonnet' },
          { modelId: 'claude-opus', name: 'Claude Opus' },
        ],
      }),
    ).toBe(true);
  });
});

describe('Issue #192: React.memo isolation & callback stabilization on canvas cards', () => {
  it('wraps HybridCanvas, WidgetCardFrame, SchemaCard, and AcpSessionCard in React.memo', () => {
    const memoType = Symbol.for('react.memo');
    expect((HybridCanvas as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((WidgetCardFrame as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((SchemaCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpSessionCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
  });

  it('eliminates inline anonymous arrow callbacks in CanvasWorkspace -> HybridCanvas and HybridCanvas -> AcpSessionCard', () => {
    const workspaceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/workspace/CanvasWorkspace.tsx'),
      'utf8',
    );
    const hybridCanvasJsx = workspaceSrc.slice(
      workspaceSrc.indexOf('<HybridCanvas'),
      workspaceSrc.indexOf('<EdgeDrawerResizeHandle'),
    );
    expect(hybridCanvasJsx).not.toMatch(/\son[A-Z]\w*=\{\s*\(/);

    const agentRegSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/registerAgentCardKinds.tsx'),
      'utf8',
    );
    const acpCardJsx = agentRegSrc.slice(
      agentRegSrc.indexOf('<AcpSessionCard'),
      agentRegSrc.indexOf('function renderRegisteredAcpSessionCard'),
    );
    expect(acpCardJsx).not.toMatch(/\son[A-Z]\w*=\{\s*\(/);
  });

  it('renders memoized HybridCanvas with WidgetCardFrame/SchemaCard and AcpSessionCard cleanly', () => {
    const tokens = THEMES.obsidian;
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          activeCanvasId: 'default',
          bundles: [makeWidgetBundle('w-1'), makeWidgetBundle('w-2', { x: 420 })],
          acpSessions: [makeSession({ sessionId: 'acp-1', x: 60, y: 320 })],
          acpRuntimeById: { 'acp-1': createInitialAcpRuntimeState('idle') },
          states: {
            'w-1': { title: 'Card 1', badge: 'live' },
            'w-2': { title: 'Card 2', badge: 'idle' },
          },
          tokens,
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
    );
    expect(html).toContain('data-widget-id="w-1"');
    expect(html).toContain('data-widget-id="w-2"');
    expect(html).toContain('data-session-id="acp-1"');
  });
});

describe('Issue #192: hub.* incremental layout patching & reload coalescing', () => {
  it('patches known hub.layout.updated items in-place without calling loadWidgets or loadAcpSessions', async () => {
    const knownWidgetIds = new Set(['w-1', 'w-2']);
    const knownAcpIds = new Set(['acp-1']);
    const patchedWidgets: CanvasLayoutItem[] = [];
    const patchedAcp: CanvasLayoutItem[] = [];

    const loadWidgets = vi.fn().mockResolvedValue(undefined);
    const loadAcpSessions = vi.fn().mockResolvedValue(undefined);
    const applyLayoutPatch = vi.fn((items: readonly CanvasLayoutItem[]) => {
      if (items.some((item) => !knownWidgetIds.has(item.widgetId))) return false;
      patchedWidgets.push(...items);
      return true;
    });
    const applyAcpLayoutPatch = vi.fn((items: readonly CanvasLayoutItem[]) => {
      if (items.some((item) => !knownAcpIds.has(item.widgetId))) return false;
      patchedAcp.push(...items);
      return true;
    });

    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: {
          canvasId: 'default',
          items: [
            {
              canvasId: 'default',
              widgetId: 'w-1',
              x: 120,
              y: 140,
              w: 320,
              h: 220,
              visible: true,
              zIndex: 2,
              pinned: false,
            },
          ],
          acpItems: [
            {
              canvasId: 'default',
              widgetId: 'acp-1',
              x: 500,
              y: 140,
              w: 360,
              h: 440,
              visible: true,
              zIndex: 3,
              pinned: false,
            },
          ],
        },
        ts: 1000,
        source: 'mcp:canvas_auto_layout',
      },
      {
        applyHitlSnapshot: vi.fn(),
        applyLayoutPatch,
        applyAcpLayoutPatch,
        loadCanvases: vi.fn().mockResolvedValue(undefined),
        loadWidgets,
        loadAcpSessions,
        refreshNotificationData: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(handled).toBe(true);
    expect(applyLayoutPatch).toHaveBeenCalledTimes(1);
    expect(applyAcpLayoutPatch).toHaveBeenCalledTimes(1);
    expect(patchedWidgets).toHaveLength(1);
    expect(patchedWidgets[0]?.x).toBe(120);
    expect(patchedAcp).toHaveLength(1);
    expect(patchedAcp[0]?.x).toBe(500);
    expect(loadWidgets).not.toHaveBeenCalled();
    expect(loadAcpSessions).not.toHaveBeenCalled();
  });

  it('falls back to full loadWidgets / loadAcpSessions when hub.layout.updated contains unknown IDs or empty payload', async () => {
    const knownWidgetIds = new Set(['w-1']);
    const knownAcpIds = new Set(['acp-1']);
    const loadWidgets = vi.fn().mockResolvedValue(undefined);
    const loadAcpSessions = vi.fn().mockResolvedValue(undefined);

    const handlers = {
      applyHitlSnapshot: vi.fn(),
      applyLayoutPatch: (items: readonly CanvasLayoutItem[]) =>
        items.every((item) => knownWidgetIds.has(item.widgetId)),
      applyAcpLayoutPatch: (items: readonly CanvasLayoutItem[]) =>
        items.every((item) => knownAcpIds.has(item.widgetId)),
      applyLayoutRemoval: (widgetId: string) => knownWidgetIds.has(widgetId),
      loadCanvases: vi.fn().mockResolvedValue(undefined),
      loadWidgets,
      loadAcpSessions,
      refreshNotificationData: vi.fn().mockResolvedValue(undefined),
    };

    // Unknown widgetId -> falls back to loadWidgets
    await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: {
          canvasId: 'default',
          items: [
            {
              canvasId: 'default',
              widgetId: 'w-unknown',
              x: 60,
              y: 80,
              w: 300,
              h: 200,
              visible: true,
              zIndex: 1,
            },
          ],
        },
        ts: 1001,
        source: 'mcp:canvas_deliver',
      },
      handlers,
    );
    expect(loadWidgets).toHaveBeenCalledTimes(1);

    // Unknown acpItem -> falls back to loadAcpSessions while known widget skips loadWidgets
    await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: {
          canvasId: 'default',
          items: [
            {
              canvasId: 'default',
              widgetId: 'w-1',
              x: 80,
              y: 80,
              w: 300,
              h: 200,
              visible: true,
              zIndex: 1,
            },
          ],
          acpItems: [
            {
              canvasId: 'default',
              widgetId: 'acp-unknown',
              x: 420,
              y: 80,
              w: 360,
              h: 440,
              visible: true,
              zIndex: 2,
            },
          ],
        },
        ts: 1002,
        source: 'mcp:canvas_auto_layout',
      },
      handlers,
    );
    expect(loadWidgets).toHaveBeenCalledTimes(1);
    expect(loadAcpSessions).toHaveBeenCalledTimes(1);

    // Known removal patches in place; unknown removal falls back
    await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: { canvasId: 'default', widgetId: 'w-1', removed: true },
        ts: 1003,
        source: 'ui:canvas.remove_widget',
      },
      handlers,
    );
    expect(loadWidgets).toHaveBeenCalledTimes(1);

    await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: { canvasId: 'default', widgetId: 'w-missing', removed: true },
        ts: 1004,
        source: 'ui:canvas.remove_widget',
      },
      handlers,
    );
    expect(loadWidgets).toHaveBeenCalledTimes(2);

    // Legacy empty payload -> falls back
    await dispatchHubSystemEvent(
      {
        topic: 'hub.layout.updated',
        payload: {},
        ts: 1005,
        source: 'mcp:canvas_layout',
      },
      handlers,
    );
    expect(loadWidgets).toHaveBeenCalledTimes(3);
  });

  it('coalesces rapid bursts and in-flight hub.acp.updated / hub.widget.updated events without request storms', async () => {
    vi.useFakeTimers();
    let nowMs = 5000;
    const loadWidgets = vi.fn().mockResolvedValue(undefined);
    let resolveInFlightAcp: (() => void) | null = null;
    const loadAcpSessions = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveInFlightAcp = resolve;
        }),
    );

    const dispatcher = createHubSystemEventDispatcher(
      {
        applyHitlSnapshot: vi.fn(),
        applyLayoutPatch: () => false,
        loadCanvases: vi.fn().mockResolvedValue(undefined),
        loadWidgets,
        loadAcpSessions,
        refreshNotificationData: vi.fn().mockResolvedValue(undefined),
      },
      { debounceMs: DEFAULT_HUB_SYNC_COALESCE_MS, now: () => nowMs },
    );

    // 1. Burst of 12 hub.acp.updated events within 40ms -> coalesces into 1 call
    const burstPromises: Array<Promise<boolean>> = [];
    for (let i = 0; i < 12; i += 1) {
      burstPromises.push(
        dispatcher.dispatch({
          topic: 'hub.acp.updated',
          payload: { action: 'updated', sessionId: `acp-${i % 3}` },
          ts: nowMs,
          source: 'acp:lifecycle',
        }),
      );
      nowMs += 3;
      vi.advanceTimersByTime(3);
    }
    expect(loadAcpSessions).toHaveBeenCalledTimes(0);

    // Advance past trailing 120ms window -> fires exactly once
    nowMs += DEFAULT_HUB_SYNC_COALESCE_MS;
    vi.advanceTimersByTime(DEFAULT_HUB_SYNC_COALESCE_MS);
    expect(loadAcpSessions).toHaveBeenCalledTimes(1);

    // 2. While first loadAcpSessions is STILL in-flight, 6 more hub.acp.updated events arrive
    const inFlightPromises: Array<Promise<boolean>> = [];
    for (let i = 0; i < 6; i += 1) {
      nowMs += 10;
      vi.advanceTimersByTime(10);
      inFlightPromises.push(
        dispatcher.dispatch({
          topic: 'hub.acp.updated',
          payload: { action: 'updated', sessionId: `acp-in-flight-${i}` },
          ts: nowMs,
          source: 'acp:lifecycle',
        }),
      );
    }
    // Must NEVER launch concurrent loadAcpSessions calls while one is in flight
    expect(loadAcpSessions).toHaveBeenCalledTimes(1);

    // Complete first in-flight request -> resolves first burst and schedules 1 trailing rerun
    resolveInFlightAcp!();
    resolveInFlightAcp = null;
    await Promise.all(burstPromises);

    nowMs += DEFAULT_HUB_SYNC_COALESCE_MS;
    vi.advanceTimersByTime(DEFAULT_HUB_SYNC_COALESCE_MS);
    expect(loadAcpSessions).toHaveBeenCalledTimes(2);

    resolveInFlightAcp!();
    await Promise.all(inFlightPromises);

    // 3. Burst of hub.widget.updated + fallback hub.layout.updated (like mcp:canvas_deliver) merges into 1 loadWidgets()
    const widgetBurst = [
      dispatcher.dispatch({
        topic: 'hub.widget.updated',
        payload: { widgetId: 'w-new' },
        ts: nowMs,
        source: 'mcp:canvas_deliver',
      }),
      dispatcher.dispatch({
        topic: 'hub.layout.updated',
        payload: {
          canvasId: 'default',
          items: [
            {
              canvasId: 'default',
              widgetId: 'w-new',
              x: 60,
              y: 80,
              w: 300,
              h: 200,
              visible: true,
              zIndex: 1,
            },
          ],
        },
        ts: nowMs + 1,
        source: 'mcp:canvas_deliver',
      }),
    ];
    expect(loadWidgets).toHaveBeenCalledTimes(0);
    nowMs += DEFAULT_HUB_SYNC_COALESCE_MS;
    await vi.advanceTimersByTimeAsync(DEFAULT_HUB_SYNC_COALESCE_MS);
    await Promise.all(widgetBurst);
    expect(loadWidgets).toHaveBeenCalledTimes(1);

    // CoalescedAsyncLoader dispose cancels pending timers cleanly
    const lateFn = vi.fn().mockResolvedValue(undefined);
    const loader = new CoalescedAsyncLoader(lateFn, { debounceMs: 120 });
    void loader.schedule();
    loader.dispose();
    await vi.advanceTimersByTimeAsync(200);
    expect(lateFn).not.toHaveBeenCalled();

    dispatcher.dispose();
  });
});
