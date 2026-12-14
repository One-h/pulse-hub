import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App, getHudDragRegion } from '@app/App';
import { useAcpSessions } from '@features/agent';
import { shouldApplyHydratedSnapshot } from '@features/agent/session/hooks/useAcpSessionLoader';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import type { AcpStreamEventPayload } from '@features/agent/timeline/model/acp-timeline/types';
import type { AcpSessionCardRecord, DesktopSettings, WidgetBundle } from '@contracts';
import {
  applyPreviewConfigPatch,
  buildDefaultPreviewDrawerRecord,
  buildPreviewRestoredSession,
  emitPreviewPermissionDecision,
  emitPreviewPermissionModeChange,
  hydratePreviewSessionDefaults,
  toDispatchedPulseEvent,
} from '@platform/preview/acpPreviewRuntime';
import { canvasGeometry } from '@features/canvas';
import {
  buildConfigReevalEvent,
  extractBundleStatesAndConfigs,
  formatActionResponseSummary,
} from '../src/features/widgets/model/widgetHelpers';
import { measureViewportSafeMetrics } from '../src/features/canvas/hooks/useCanvasViewport';
import { useCanvasState } from '../src/app/workspace/useCanvasState';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';

function makeMinimalBundle(overrides?: Partial<WidgetBundle>): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.test.sample',
        name: 'Sample Card',
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        topics: ['test.topic'],
        defaultSize: { w: 320, h: 200 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        configSchema: {
          type: 'object',
          properties: {
            threshold: {
              type: 'number',
              title: 'Threshold',
              default: 80,
            },
          },
        },
      },
      logicJs: 'export function onEvent(evt, state) { return state; }',
    },
    state: {
      widgetId: 'com.test.sample',
      state: { value: 42 },
      updatedAt: 1000,
    },
    config: null,
    layout: null,
    allowAiRead: true,
    ...overrides,
  };
}

function makeAcpRecord(overrides?: Partial<AcpSessionCardRecord>): AcpSessionCardRecord {
  return {
    sessionId: 'acp-1',
    canvasId: 'canvas-a',
    title: 'Claude · repo',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: 'remote-123',
    model: 'claude-sonnet-4-5',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 2,
    pinned: false,
    status: 'done',
    lastError: null,
    modelId: 'claude-sonnet-4-5',
    availableModels: [],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('L1: Frontend Orchestrator Submodules & Contract Preservation (Issue #141)', () => {
  it('preserves primary entry exports for useCanvasState, useAcpSessions, App, and getHudDragRegion', () => {
    expect(typeof useCanvasState).toBe('function');
    expect(typeof useAcpSessions).toBe('function');
    expect(typeof App).toBe('function');
    expect(getHudDragRegion(null)).toBe('deep');
    expect(getHudDragRegion('right')).toBe('false');
  });

  it('formats action response summaries and extracts widget states/configs cleanly', () => {
    expect(formatActionResponseSummary(null)).toBe('');
    expect(formatActionResponseSummary('')).toBe('');
    expect(formatActionResponseSummary('  ok  ')).toBe(' · ok');
    expect(formatActionResponseSummary('x'.repeat(80))).toBe(` · ${'x'.repeat(60)}`);
    expect(formatActionResponseSummary({ message: 'Deployed' })).toBe(' · Deployed');
    expect(formatActionResponseSummary({ status: 'queued' })).toBe(' · queued');
    expect(formatActionResponseSummary(['ignored'])).toBe('');

    const bundle = makeMinimalBundle();
    const extracted = extractBundleStatesAndConfigs([bundle]);
    expect(extracted.states['com.test.sample']).toEqual({ value: 42 });
    expect(extracted.configs['com.test.sample']).toEqual({ threshold: 80 });

    const prevEvt = { topic: 'test.topic', payload: { value: 9 }, ts: 100, source: 'bus' };
    const fromPrev = buildConfigReevalEvent(bundle, { value: 42 }, prevEvt, undefined, 5000);
    expect(fromPrev).toEqual({ ...prevEvt, ts: 5000, source: 'ui:config' });

    const fallbackEvt = { topic: 'test.topic', payload: { value: 11 }, ts: 200, source: 'sample' };
    expect(buildConfigReevalEvent(bundle, { value: 42 }, undefined, fallbackEvt, 5000)).toEqual({
      ...fallbackEvt,
      ts: 5000,
      source: 'ui:config',
    });

    const fallbackState = buildConfigReevalEvent(bundle, { value: 42 }, undefined, undefined, 5000);
    expect(fallbackState).toEqual({
      topic: 'test.topic',
      payload: { value: 42 },
      ts: 5000,
      source: 'ui:config',
    });
  });

  it('resets activeCanvasId and matching edgeSummon bindings when deleting a canvas in preview mode', () => {
    const settings: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      activeCanvasId: 'ops',
      edgeSummon: {
        ...DEFAULT_DESKTOP_SETTINGS.edgeSummon,
        left: { ...DEFAULT_DESKTOP_SETTINGS.edgeSummon?.left, canvasId: 'ops' },
        right: { ...DEFAULT_DESKTOP_SETTINGS.edgeSummon?.right, canvasId: 'work' },
      },
    };

    const untouched = canvasGeometry.cleanupDeletedCanvasSettings(settings, 'other');
    expect(untouched).toBe(settings);

    const cleaned = canvasGeometry.cleanupDeletedCanvasSettings(settings, 'ops');
    expect(cleaned.activeCanvasId).toBe('default');
    expect(cleaned.edgeSummon?.left?.canvasId).toBe('default');
    expect(cleaned.edgeSummon?.right?.canvasId).toBe('work');
  });

  it('measures viewport safe metrics with explicit overrides and fallback defaults', () => {
    const custom = measureViewportSafeMetrics({
      width: 1440,
      height: 900,
      topInset: 96,
      bottomInset: 110,
    });
    expect(custom).toEqual({ width: 1440, height: 900, topInset: 96, bottomInset: 110 });

    const defaults = measureViewportSafeMetrics();
    expect(defaults.width).toBeGreaterThan(0);
    expect(defaults.height).toBeGreaterThan(0);
    expect(defaults.topInset).toBeGreaterThan(0);
    expect(defaults.bottomInset).toBeGreaterThan(0);
  });

  it('handles ACP preview record defaults, config patching, restore fallback, and pulse dispatch events', () => {
    const drawer = buildDefaultPreviewDrawerRecord('custom', '~/repo', 'ask', 'work');
    expect(drawer.sessionId).toBe('acp-drawer');
    expect(drawer.engine).toBe('claude');
    expect(drawer.visible).toBe(false);
    expect(drawer.canvasId).toBe('work');

    const hydrated = hydratePreviewSessionDefaults([
      makeAcpRecord({ modelId: undefined, availableModels: [], permissionMode: undefined }),
    ]);
    expect(hydrated[0].modelId).toBeTruthy();
    expect(hydrated[0].availableModels?.length).toBeGreaterThan(0);
    expect(hydrated[0].permissionMode).toBe('ask');

    const base = makeAcpRecord();
    const renamedOnly = applyPreviewConfigPatch(base, 'claude', '/tmp/repo', 'New Title', 2000);
    expect(renamedOnly.remoteSessionId).toBe('remote-123');
    expect(renamedOnly.status).toBe('done');
    expect(renamedOnly.title).toBe('New Title');

    const engineChanged = applyPreviewConfigPatch(base, 'codex', '/tmp/repo', 'Codex · repo', 2000);
    expect(engineChanged.remoteSessionId).toBeNull();
    expect(engineChanged.status).toBe('idle');
    expect(engineChanged.engine).toBe('codex');

    const archived = makeAcpRecord({
      sessionId: 'acp-archived',
      canvasId: 'deleted-canvas',
      visible: false,
      archived: true,
      archivedAt: 1500,
      zIndex: 1,
    });
    const activePeer = makeAcpRecord({ sessionId: 'acp-active', canvasId: 'default', zIndex: 7 });
    const restored = buildPreviewRestoredSession(
      archived,
      [archived, activePeer],
      'default',
      ['default'],
      3000,
    );
    expect(restored.canvasId).toBe('default');
    expect(restored.visible).toBe(true);
    expect(restored.archived).toBe(false);
    expect(restored.archivedAt).toBeNull();
    expect(restored.zIndex).toBe(8);

    const pulse = toDispatchedPulseEvent('acp-child', 'default', 'acp_spawn', 'acp-parent');
    expect(pulse.topic).toBe('hub.acp.dispatched');
    expect(pulse.source).toBe('acp:acp-parent');
    expect(pulse.payload).toMatchObject({
      action: 'acp_spawn',
      targetSessionId: 'acp-child',
      sourceSessionId: 'acp-parent',
      canvasId: 'default',
    });
  });

  it('emits deterministic preview permission sequences and evaluates hydrated snapshot eligibility', () => {
    const decisionEvents: AcpStreamEventPayload[] = [];
    emitPreviewPermissionDecision('acp-1', 'req-1', 'reject', '/tmp/demo', (ev) =>
      decisionEvents.push(ev),
    );
    expect(decisionEvents.map((e) => e.kind)).toEqual([
      'permissionResolved',
      'textChunk',
      'turnFinished',
    ]);

    const modeEvents: AcpStreamEventPayload[] = [];
    emitPreviewPermissionModeChange(
      'acp-1',
      'auto_session',
      [{ requestId: 'req-2', title: 'Edit config' }],
      (ev) => modeEvents.push(ev),
    );
    expect(modeEvents.map((e) => e.kind)).toEqual([
      'permissionResolved',
      'textChunk',
      'turnFinished',
    ]);

    const empty = createInitialAcpRuntimeState('idle');
    const populated = {
      ...createInitialAcpRuntimeState('done'),
      items: [{ id: '1', kind: 'user' as const, text: 'hi', ts: 1 }],
      hydratedSeq: 1,
    };
    expect(shouldApplyHydratedSnapshot(undefined, empty)).toBe(true);
    expect(shouldApplyHydratedSnapshot(empty, populated)).toBe(true);
    expect(shouldApplyHydratedSnapshot(populated, empty)).toBe(false);
  });

  it('renders App shell with intact HUD, status strip, canvas workspace, and bottom dock markup', () => {
    const html = renderToStaticMarkup(
      React.createElement(App, {
        initialActiveEdge: null,
        initialFramelessGlass: false,
      }),
    );
    expect(html).toContain('data-edge-mode="standard"');
    expect(html).toContain('data-testid="hud-hitl-trigger"');
    expect(html).toContain('data-testid="hud-notifications-trigger"');
    expect(html).toContain('data-testid="hud-agent-trigger"');
    expect(html).toContain('data-testid="hud-settings-trigger"');
    expect(html).toContain('data-testid="hud-pause-routing-btn"');
    expect(html).toContain('class="hybrid-canvas-root');
    expect(html).toContain('class="bottom-dock');
  });
});
