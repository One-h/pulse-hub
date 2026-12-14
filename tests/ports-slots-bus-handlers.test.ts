import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BusEvent, CanvasLayoutItem, WidgetBundle } from '@contracts';
import {
  WidgetCardFrame,
  widgetPorts,
  type WidgetFrameExtension,
} from '@features/widgets';
import {
  clearWidgetFrameExtensionsForTests,
  getRegisteredWidgetFrameExtensions,
} from '../src/features/widgets/frame/frameExtensions';
import {
  getWidgetAgentPort,
  getWidgetNotificationPort,
} from '../src/features/widgets/model/widgetPorts';
import { resolveArtifactSourceInfo } from '@features/artifacts/model/artifactDeliverables';
import { getArtifactSessionPort } from '@features/artifacts/model/sessionPort';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';
import { matchesBusTopicPattern } from '../src/platform/events';
import { createAppCoordinator } from '../src/app/appCoordinator';
import {
  APP_BUS_HANDLERS,
  createHubSystemEventDispatcher,
  dispatchAppBusEvent,
  dispatchHubSystemEvent,
} from '../src/app/busHandlers';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { registerWorkspaceExtensions } from '../src/app/workspace/registerWorkspaceExtensions';

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function makePlainBundle(id: string): WidgetBundle & { layout: CanvasLayoutItem } {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: 'Test Card',
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: 320, h: 200 },
        permissions: { network: [] },
        topics: ['test.topic'],
      },
      viewJs: '',
    },
    state: {
      widgetId: id,
      state: { title: 'Hello', blocks: [] },
      updatedAt: 1,
    },
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: 40,
      y: 40,
      w: 320,
      h: 200,
      visible: true,
      zIndex: 1,
    },
    allowAiRead: true,
  };
}

describe('Issue #407: Feature Layering, Ports, Frame Slots, and Registered Bus Handlers', () => {
  it('enforces strict L0-L5 unidirectional feature graph with 0 cycles, 0 TODO(#407), and useBusEvents <= 300 lines', () => {
    const featuresRoot = path.resolve(process.cwd(), 'src/features');
    const layers: Record<string, number> = {
      canvas: 0,
      widgets: 1,
      artifacts: 2,
      agent: 3,
      desktop: 4,
      hitl: 4,
      notifications: 4,
      search: 4,
      settings: 5,
    };

    const features = fs
      .readdirSync(featuresRoot)
      .filter((name) => fs.statSync(path.join(featuresRoot, name)).isDirectory())
      .sort();
    const adj = new Map<string, Set<string>>();
    const violations: string[] = [];

    for (const feature of features) {
      const deps = new Set<string>();
      adj.set(feature, deps);
      for (const file of walkTsFiles(path.join(featuresRoot, feature))) {
        const text = fs.readFileSync(file, 'utf8');
        const aliasRe = /(?:from\s+['"]|import\s*\(\s*['"])@features\/([^/'"]+)/g;
        let match: RegExpExecArray | null;
        while ((match = aliasRe.exec(text))) {
          const target = match[1];
          if (target !== feature) {
            deps.add(target);
            if (layers[feature] <= layers[target]) {
              violations.push(`${feature} -> ${target} in ${path.relative(process.cwd(), file)}`);
            }
          }
        }
        const relRe = /(?:from\s+['"]|import\s*\(\s*['"])(\.\.[^'"]+)['"]/g;
        while ((match = relRe.exec(text))) {
          const resolved = path.resolve(path.dirname(file), match[1]);
          const relToFeatures = path.relative(featuresRoot, resolved);
          if (!relToFeatures.startsWith('..') && !path.isAbsolute(relToFeatures)) {
            const target = relToFeatures.split(path.sep)[0];
            if (target && target !== feature) {
              deps.add(target);
              if (layers[feature] <= layers[target]) {
                violations.push(
                  `${feature} -> ${target} (rel) in ${path.relative(process.cwd(), file)}`,
                );
              }
            }
          }
        }
        expect(text).not.toContain('TODO(#407)');
      }
    }

    expect(violations).toEqual([]);

    // DFS cycle check across feature dependency graph
    const color = new Map<string, 1 | 2>();
    const cycles: string[] = [];
    const visit = (node: string, stack: string[]) => {
      color.set(node, 1);
      stack.push(node);
      for (const next of adj.get(node) ?? []) {
        if (color.get(next) === 1) {
          cycles.push([...stack.slice(stack.indexOf(next)), next].join(' -> '));
        } else if (!color.has(next)) {
          visit(next, stack);
        }
      }
      stack.pop();
      color.set(node, 2);
    };
    for (const feature of features) {
      if (!color.has(feature)) visit(feature, []);
    }
    expect(cycles).toEqual([]);

    const useBusEventsPath = path.resolve(process.cwd(), 'src/app/useBusEvents.ts');
    const lineCount = fs.readFileSync(useBusEventsPath, 'utf8').split(/\r?\n/).length;
    expect(lineCount).toBeLessThanOrEqual(300);
  });

  it('wires WidgetFrameExtension slots cleanly and restores workspace extensions', () => {
    const prevExtensions = [...getRegisteredWidgetFrameExtensions()];
    clearWidgetFrameExtensionsForTests();

    try {
      const customExt: WidgetFrameExtension = {
        id: 'test-ext',
        priority: 5,
        getExtraChromeHeight: () => ({ base: 10, intrinsic: 12, semantic: 8 }),
        getFrameAttributes: () => ({
          classNames: ['test-ext-frame'],
          dataAttributes: { 'data-test-ext': 'active' },
        }),
        renderHeaderBadges: () => React.createElement('span', { 'data-testid': 'ext-badge' }, 'EXT'),
        renderToolbarActions: () =>
          React.createElement('button', { type: 'button', 'data-testid': 'ext-toolbar' }, 'T'),
        renderSubHeader: () => React.createElement('div', { 'data-testid': 'ext-sub' }, 'SUB'),
        renderFooter: () => React.createElement('div', { 'data-testid': 'ext-footer' }, 'FOOT'),
        renderExportItems: () =>
          React.createElement('button', { type: 'button', 'data-testid': 'ext-export' }, 'EXP'),
      };
      const dispose = widgetPorts.registerWidgetFrameExtension(customExt);

      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: 'en-US', resolvedLocale: 'en-US', onChangeLocalePreference: vi.fn() },
          React.createElement(WidgetCardFrame, {
            bundle: makePlainBundle('w-slot-test'),
            widgetConfig: null,
            secretKeySet: new Set<string>(),
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            cardPointerEventsEnabled: true,
            isSelected: false,
            dragPreview: null,
            resizingPreview: null,
            runningActionKey: null,
            lastActionOutcome: null,
            registerFrameRef: vi.fn(),
            onHoverWidget: vi.fn(),
            onShiftSelectPointerDown: vi.fn(),
            onDragStart: vi.fn(),
            onResizeStart: vi.fn(),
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

      expect(html).toContain('test-ext-frame');
      expect(html).toContain('data-test-ext="active"');
      expect(html).toContain('data-testid="ext-badge"');
      expect(html).toContain('data-testid="ext-toolbar"');
      expect(html).toContain('data-testid="ext-sub"');
      expect(html).toContain('data-testid="ext-footer"');
      expect(html).toContain('data-testid="ext-export"');

      dispose();
    } finally {
      clearWidgetFrameExtensionsForTests();
      for (const ext of prevExtensions) {
        widgetPorts.registerWidgetFrameExtension(ext);
      }
      registerWorkspaceCardKinds();
      registerWorkspaceExtensions();
    }
  });

  it('injects AgentPort, SessionPort, and NotificationPort from app composition root', () => {
    registerWorkspaceCardKinds();
    registerWorkspaceExtensions();

    expect(getWidgetAgentPort()).not.toBeNull();
    expect(getWidgetNotificationPort()).not.toBeNull();
    expect(getArtifactSessionPort()).not.toBeNull();

    const spec = getWidgetAgentPort()!.resolveActiveAgentSpec(
      [{ id: 'claude', label: 'Claude', command: 'claude', args: [], installed: true }],
      { selectedId: 'claude', customCommand: '', customArgs: '' },
    );
    expect(spec?.command).toBe('claude');

    const sourceInfo = resolveArtifactSourceInfo(
      {
        artifactId: 'art-1',
        kind: 'rich',
        version: 1,
        sourceSessionId: 'missing-session',
      },
      [],
      [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
      'default',
      'en-US',
    );
    expect(sourceInfo?.status).toBe('missing');
  });

  it('dispatches Bus events in explicit cross-feature order and preserves topic matching semantics', async () => {
    expect(matchesBusTopicPattern('hub.*', 'hub.widget.updated')).toBe(true);
    expect(matchesBusTopicPattern('hub.*', 'system.pulse')).toBe(false);
    expect(matchesBusTopicPattern('*', 'anything')).toBe(true);
    expect(matchesBusTopicPattern('hub.hitl.updated', 'hub.hitl.updated')).toBe(true);

    // Verify ordering: order 10 (recent non-hub) -> 20 (artifacts signals) -> 30 (hub.*) -> 100 (*)
    const orders = APP_BUS_HANDLERS.map((h) => h.order ?? 0);
    for (let i = 1; i < orders.length; i += 1) {
      expect(orders[i]).toBeGreaterThanOrEqual(orders[i - 1]);
    }

    const coordinator = createAppCoordinator();
    const signalOrder: string[] = [];
    coordinator.on('busArtifactSignal', (sig) => {
      signalOrder.push(`signal:${sig.kind}`);
    });
    const loadWidgets = vi.fn(async () => {
      signalOrder.push('loadWidgets');
    });
    const applyHitlSnapshot = vi.fn();
    const refreshNotificationData = vi.fn(async () => undefined);
    const emitPulseEvents = vi.fn();

    const hubDispatcher = createHubSystemEventDispatcher(
      {
        applyHitlSnapshot,
        loadCanvases: vi.fn(async () => undefined),
        loadWidgets,
        refreshNotificationData,
      },
      { debounceMs: 0 },
    );

    const deps = {
      coordinator,
      hubDispatcher,
      widgetRuntimeStore: {
        getState: () => undefined,
        setState: vi.fn(),
        subscribe: () => () => {},
        getSnapshot: () => ({}),
      } as unknown as Parameters<typeof dispatchAppBusEvent>[1]['widgetRuntimeStore'],
      persistWidgetState: vi.fn(),
      emitPulseEvents,
      getBundles: () => [],
      getConfigs: () => ({}),
      getLocale: () => 'en-US' as const,
    };

    const widgetEvt: BusEvent = {
      topic: 'hub.widget.deleted',
      payload: { widgetId: 'w-1' },
      ts: 100,
      source: 'test',
    };
    await dispatchAppBusEvent(widgetEvt, deps);
    // Artifact signal MUST fire before hubDispatcher triggers loadWidgets
    expect(signalOrder).toEqual(['signal:widget_deleted', 'loadWidgets']);
    expect(emitPulseEvents).not.toHaveBeenCalled();

    const customEvt: BusEvent = {
      topic: 'system.pulse',
      payload: { value: 42 },
      ts: 200,
      source: 'test',
    };
    await dispatchAppBusEvent(customEvt, deps);
    expect(coordinator.getRecentTopicEvent('system.pulse')).toEqual(customEvt);
    expect(emitPulseEvents).toHaveBeenCalledWith([customEvt]);

    const hitlHandled = await dispatchHubSystemEvent(
      {
        topic: 'hub.hitl.updated',
        payload: { pendingAsks: [], presents: [] },
        ts: 300,
        source: 'test',
      },
      {
        applyHitlSnapshot,
        loadCanvases: vi.fn(async () => undefined),
        loadWidgets,
        refreshNotificationData,
      },
    );
    expect(hitlHandled).toBe(true);
    expect(applyHitlSnapshot).toHaveBeenCalledTimes(1);

    hubDispatcher.dispose();
  });
});
