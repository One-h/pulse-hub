import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_VIEWPORTS_KEY = 'pulse-hub:preview:viewports-by-canvas';
const THEME_STORAGE_KEY = 'pulse-hub:theme-id';

function parseTransform(transformStr: string): { x: number; y: number; scale: number } {
  const translateMatch = transformStr.match(/translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)/);
  const scaleMatch = transformStr.match(/scale\(([^)]+)\)/);
  return {
    x: translateMatch ? Number(translateMatch[1]) : Number.NaN,
    y: translateMatch ? Number(translateMatch[2]) : Number.NaN,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  };
}

function build16CardTopologySeed() {
  const now = 1765000000000;
  const canvases = [{ id: 'default', name: 'Workspace', sortOrder: 0 }];

  const sessions = [
    {
      sessionId: 'acp-root-1',
      canvasId: 'default',
      title: 'Lead Architect',
      engine: 'claude',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: null,
      archived: false,
      x: 80,
      y: 80,
      w: 320,
      h: 220,
      visible: true,
      zIndex: 1,
      pinned: false,
      status: 'done',
      timeline: [{ id: 'u1', kind: 'user', text: 'Design canvas pan/zoom fast path', ts: now - 5000 }],
      archivedAt: null,
      createdAt: now - 12000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-child-1a',
      canvasId: 'default',
      title: 'Worker: DOM Fastpath',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: 'acp-root-1',
      archived: false,
      x: 480,
      y: 60,
      w: 320,
      h: 210,
      visible: true,
      zIndex: 2,
      pinned: false,
      status: 'done',
      timeline: [{ id: 'u2', kind: 'user', text: 'Implement stage transform fast path', ts: now - 4000 }],
      archivedAt: null,
      createdAt: now - 10000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-child-1b',
      canvasId: 'default',
      title: 'Worker: Topology Cache',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: 'acp-root-1',
      archived: false,
      x: 480,
      y: 320,
      w: 320,
      h: 210,
      visible: true,
      zIndex: 3,
      pinned: false,
      status: 'done',
      timeline: [{ id: 'u3', kind: 'user', text: 'Eliminate PulseOverlayCanvas reflow', ts: now - 3500 }],
      archivedAt: null,
      createdAt: now - 9500,
      updatedAt: now,
    },
    {
      sessionId: 'acp-grand-1',
      canvasId: 'default',
      title: 'QA: Browser Perf',
      engine: 'agy',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: 'acp-child-1a',
      archived: false,
      x: 880,
      y: 60,
      w: 320,
      h: 210,
      visible: true,
      zIndex: 4,
      pinned: false,
      status: 'done',
      timeline: [{ id: 'u4', kind: 'user', text: 'Verify 16-card 0-FPS idle & smoothness', ts: now - 3000 }],
      archivedAt: null,
      createdAt: now - 9000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-root-2',
      canvasId: 'default',
      title: 'CSS Layer Audit',
      engine: 'claude',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: null,
      archived: false,
      x: 80,
      y: 580,
      w: 320,
      h: 210,
      visible: true,
      zIndex: 5,
      pinned: false,
      status: 'done',
      timeline: [{ id: 'u5', kind: 'user', text: 'Remove wildcard rules & manage will-change', ts: now - 2500 }],
      archivedAt: null,
      createdAt: now - 8500,
      updatedAt: now,
    },
    {
      sessionId: 'acp-child-2a',
      canvasId: 'default',
      title: 'Worker: Memo Shield',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: 'acp-root-2',
      archived: false,
      x: 480,
      y: 580,
      w: 320,
      h: 210,
      visible: true,
      zIndex: 6,
      pinned: false,
      status: 'waiting',
      timeline: [{ id: 'u6', kind: 'user', text: 'Protect React.memo via --ph-stage-scale', ts: now - 2000 }],
      archivedAt: null,
      createdAt: now - 8000,
      updatedAt: now,
    },
  ];

  const artifactSpecs = [
    { id: 'com.pulsehub.artifact.fp-1', name: 'Viewport Store Spec', kind: 'markdown', source: 'acp-root-1', x: 80, y: 340 },
    { id: 'com.pulsehub.artifact.fp-2', name: 'Fastpath Metrics', kind: 'rich', source: 'acp-child-1a', x: 880, y: 320 },
    { id: 'com.pulsehub.artifact.fp-3', name: 'Reflow Audit PR', kind: 'pr', source: 'acp-child-1b', x: 880, y: 580 },
    { id: 'com.pulsehub.artifact.fp-4', name: 'Trace Summary', kind: 'markdown', source: 'acp-grand-1', x: 1280, y: 60 },
    { id: 'com.pulsehub.artifact.fp-5', name: 'GPU Layer Report', kind: 'rich', source: 'acp-root-2', x: 1280, y: 320 },
    { id: 'com.pulsehub.artifact.fp-6', name: 'LOD Scale Matrix', kind: 'markdown', source: 'acp-child-2a', x: 1280, y: 580 },
  ];

  const monitorSpecs = [
    { id: 'com.pulsehub.artifact.mon-1', name: 'Frame Budget', x: 80, y: 840 },
    { id: 'com.pulsehub.artifact.mon-2', name: 'Reflow Counter', x: 480, y: 840 },
    { id: 'com.pulsehub.artifact.mon-3', name: 'Memory RSS', x: 880, y: 840 },
    { id: 'com.pulsehub.artifact.mon-4', name: 'Idle FPS Check', x: 1280, y: 840 },
  ];

  const customWidgets = [
    ...artifactSpecs.map((spec) => ({
      manifest: {
        schemaVersion: '1.0',
        id: spec.id,
        name: spec.name,
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 320, h: 190 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: spec.kind,
          artifactId: spec.id,
          version: 1,
          sourceSessionId: spec.source,
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    })),
    ...monitorSpecs.map((spec) => ({
      manifest: {
        schemaVersion: '1.0',
        id: spec.id,
        name: spec.name,
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 320, h: 180 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    })),
  ];

  const layoutsByCanvas = {
    default: [
      ...artifactSpecs.map((spec, idx) => ({
        canvasId: 'default',
        widgetId: spec.id,
        x: spec.x,
        y: spec.y,
        w: 320,
        h: 190,
        visible: true,
        zIndex: 10 + idx,
        pinned: false,
      })),
      ...monitorSpecs.map((spec, idx) => ({
        canvasId: 'default',
        widgetId: spec.id,
        x: spec.x,
        y: spec.y,
        w: 320,
        h: 180,
        visible: true,
        zIndex: 20 + idx,
        pinned: false,
      })),
    ],
  };

  const states: Record<string, unknown> = {};
  for (const spec of artifactSpecs) {
    states[spec.id] =
      spec.kind === 'rich'
        ? {
            title: spec.name,
            subtitle: '0 reflows / 0 FPS idle',
            badge: 'VERIFIED',
            badgeTone: 'success',
            blocks: [{ type: 'kpi', label: 'Reflows', value: '0', tone: 'success' }],
          }
        : spec.kind === 'pr'
          ? {
              title: spec.name,
              badge: 'READY',
              badgeTone: 'accent',
              pr: {
                status: 'open',
                branch: 'perf/issue-324-canvas-pan-zoom-fastpath',
                ci: 'checks passing',
                filesChanged: 12,
                additions: 320,
                deletions: 90,
                summary: 'DOM fast path + viewport isolation + topology cache.',
              },
            }
          : {
              title: spec.name,
              markdown: `### ${spec.name}\n\nPure math projection with zero forced reflow during pan/zoom.`,
            };
  }
  for (const spec of monitorSpecs) {
    states[spec.id] = {
      title: spec.name,
      blocks: [{ type: 'kpi', label: spec.name, value: '0 ms', tone: 'success' }],
    };
  }

  return { canvases, sessions, customWidgets, layoutsByCanvas, states };
}

const RENDER_PROBE_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="probe-root" style="width:100vw;height:100vh"></div>
    <script type="module">
      import '/src/app/styles.css';
      import React, { Profiler } from 'react';
      import ReactDOM from 'react-dom/client';
      import { AppHudHeader } from '/src/app/AppHudHeader.tsx';
      import { AppModals } from '/src/app/AppModals.tsx';
      import { resolveCardDescriptors } from '/src/features/canvas/index.ts';
      import { BottomDock } from '/src/app/workspace/BottomDock.tsx';
      import { CanvasMinimap } from '/src/features/canvas/components/CanvasMinimap.tsx';
      import { HybridCanvas } from '/src/app/workspace/HybridCanvas.tsx';
      import { I18nProvider } from '/src/shared/i18n/index.ts';
      import { createAcpRuntimeStore } from '/src/features/agent/index.ts';
      import { createAppCoordinator } from '/src/app/appCoordinator.ts';
      import { AppRuntimeProvider } from '/src/app/AppRuntimeProvider.tsx';
      import { AppWorkspaceProvider, useAppWorkspace } from '/src/app/AppWorkspaceContext.tsx';
      import { createPulseFeedStore } from '/src/features/widgets/model/pulseFeedStore.ts';
      import { createViewportStore } from '/src/features/canvas/model/viewportStore.ts';
      import { createWidgetRuntimeStore } from '/src/features/widgets/model/widgetRuntimeStore.ts';

      window.__probeCounts = {
        workspaceShell: 0,
        hudHeader: 0,
        appModals: 0,
        bottomDock: 0,
        widgetCard: 0,
        acpCard: 0,
      };

      const trackedBundle = {
        package: {
          manifest: new Proxy(
            {
              schemaVersion: '1.0',
              id: 'w-probe-1',
              name: 'Probe Card',
              version: '1.0.0',
              author: 'test',
              renderer: 'schema',
              defaultSize: { w: 280, h: 180 },
              topics: [],
              sources: [],
              permissions: { network: [] },
              configSchema: {},
              actions: [],
            },
            {
              get(target, prop, receiver) {
                if (prop === 'renderer') {
                  window.__probeCounts.widgetCard += 1;
                }
                return Reflect.get(target, prop, receiver);
              },
            },
          ),
          logicJs: null,
          viewHtml: null,
        },
        layout: {
          canvasId: 'default',
          widgetId: 'w-probe-1',
          x: 80,
          y: 80,
          w: 280,
          h: 180,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
        state: {
          widgetId: 'w-probe-1',
          state: { title: 'Probe Card' },
          updatedAt: 1000,
        },
        config: null,
      };
      const probeBundles = [trackedBundle];

      const trackedSession = new Proxy(
        {
          sessionId: 'acp-probe-1',
          canvasId: 'default',
          title: 'Probe Session',
          engine: 'claude',
          cwd: '/tmp/repo',
          x: 420,
          y: 80,
          w: 340,
          h: 220,
          visible: true,
          zIndex: 2,
          pinned: false,
          status: 'idle',
          timeline: [],
          archived: false,
          archivedAt: null,
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          get(target, prop, receiver) {
            if (prop === 'engine') {
              window.__probeCounts.acpCard += 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      const probeSessions = [trackedSession];

      const stores = {
        widgetRuntimeStore: createWidgetRuntimeStore(),
        acpRuntimeStore: createAcpRuntimeStore(),
        pulseFeedStore: createPulseFeedStore(),
        viewportStore: createViewportStore({ offsetX: 0, offsetY: 0, scale: 1 }),
        coordinator: createAppCoordinator(),
      };
      window.__probeViewportStore = stores.viewportStore;

      const ProbeCanvasArea = React.memo(function ProbeCanvasArea() {
        const ws = useAppWorkspace();
        window.__probeCounts.workspaceShell += 1;
        window.__probeCanvasCtrl = ws.canvas;

        const handleToggleMarquee = React.useCallback(
          () => ws.canvas.setMarqueeMode((p) => !p),
          [ws.canvas.setMarqueeMode],
        );
        const handleFitToView = React.useCallback(
          () => ws.canvas.handleFitToView(),
          [ws.canvas.handleFitToView],
        );
        const handleAutoLayout = React.useCallback(
          (s) => void ws.canvas.handleAutoLayout(s),
          [ws.canvas.handleAutoLayout],
        );
        const handleSelectCanvas = React.useCallback(
          (id) => void ws.canvas.handleSwitchCanvas(id),
          [ws.canvas.handleSwitchCanvas],
        );
        const handleCreateCanvas = React.useCallback(
          (name) => void ws.canvas.handleCreateCanvas(name),
          [ws.canvas.handleCreateCanvas],
        );
        const handleRenameCanvas = React.useCallback(
          (id, name) => void ws.canvas.handleRenameCanvas(id, name),
          [ws.canvas.handleRenameCanvas],
        );
        const handleDeleteCanvas = React.useCallback(
          (id) => void ws.canvas.handleDeleteCanvas(id),
          [ws.canvas.handleDeleteCanvas],
        );
        const handleAddWidget = React.useCallback(
          (id) => void ws.canvas.handleAddWidgetToCanvas(id),
          [ws.canvas.handleAddWidgetToCanvas],
        );
        const handleRemoveWidget = React.useCallback(
          (id) => void ws.canvas.handleRemoveFromCanvas(id),
          [ws.canvas.handleRemoveFromCanvas],
        );
        const handleInstallWidget = React.useCallback(
          (pkg) => ws.canvas.handleInstallBuiltinWidget(pkg),
          [ws.canvas.handleInstallBuiltinWidget],
        );
        const handleOpenConfig = React.useCallback(
          (b) => ws.canvas.setConfigTargetId(b.package.manifest.id),
          [ws.canvas.setConfigTargetId],
        );
        const handleFocusOffscreen = React.useCallback(() => {}, []);
        const handleExport = React.useCallback(
          (id) => void ws.canvas.handleExportWidget(id),
          [ws.canvas.handleExportWidget],
        );
        const handleDelete = React.useCallback(
          (id) => void ws.canvas.handleDeleteWidget(id),
          [ws.canvas.handleDeleteWidget],
        );

        const minimapCards = React.useMemo(
          () =>
            resolveCardDescriptors(
              [...ws.canvas.bundles, ...ws.acpSessions.sessions],
              { canvasId: ws.desktop.activeCanvasId },
            ),
          [ws.acpSessions.sessions, ws.canvas.bundles, ws.desktop.activeCanvasId],
        );

        return React.createElement(
          I18nProvider,
          {
            localePreference: ws.desktop.localePreference,
            resolvedLocale: ws.desktop.resolvedLocale,
            onChangeLocalePreference: ws.handleChangeLocalePreference,
          },
          React.createElement(
            Profiler,
            {
              id: 'hud',
              onRender: () => {
                window.__probeCounts.hudHeader += 1;
              },
            },
            React.createElement(AppHudHeader),
          ),
          React.createElement(HybridCanvas, {
            activeCanvasId: ws.desktop.activeCanvasId,
            canvases: ws.canvas.canvases,
            bundles: probeBundles,
            acpSessions: probeSessions,
            configs: ws.canvas.configs,
            secretKeySet: ws.canvas.secretKeySet,
            tokens: ws.desktop.activeTheme,
            marqueeMode: ws.canvas.marqueeMode,
            spaceHeld: ws.canvas.spaceHeld,
            windowHidden: ws.desktop.windowHidden,
            lowPower: ws.desktop.lowPower,
            runningActionKey: ws.canvas.runningActionKey,
            lastActionOutcome: ws.canvas.lastActionOutcome,
            onViewportChange: ws.canvas.setViewport,
            onFastPathViewport: ws.canvas.applyFastPathViewport,
            onCommitFastPathViewport: ws.canvas.commitFastPathViewport,
            onChangeMarqueeMode: ws.canvas.setMarqueeMode,
            onSpaceHeldChange: ws.canvas.setSpaceHeld,
            onLayoutChange: ws.canvas.handleLayoutChange,
            onBatchLayoutChange: ws.canvas.handleBatchLayoutChange,
            onOpenConfig: handleOpenConfig,
            onTriggerAction: ws.canvas.handleTriggerAction,
            onTriggerActionById: ws.canvas.handleTriggerActionById,
            onSandboxStateUpdate: ws.canvas.handleSandboxStateUpdate,
            onRemixWidget: ws.agent.handleRemixWidget,
            onRemoveFromCanvas: handleRemoveWidget,
            onExportWidget: handleExport,
            onDeleteWidget: handleDelete,
          }),
          React.createElement(CanvasMinimap, {
            activeCanvasId: ws.desktop.activeCanvasId,
            cards: minimapCards,
            isEdgeAdapted: false,
            rightDrawerOpen: false,
            visible: true,
            collapsed: false,
            onToggleCollapsed: ws.minimap.toggleMinimapCollapsed,
            onViewportChange: ws.canvas.setViewport,
            onFastPathViewportChange: ws.canvas.applyFastPathViewport,
            onViewportCommit: ws.canvas.commitViewport,
            onViewportJump: ws.canvas.jumpViewport,
            onFocusOffscreenCard: handleFocusOffscreen,
          }),
          React.createElement(
            Profiler,
            {
              id: 'dock',
              onRender: () => {
                window.__probeCounts.bottomDock += 1;
              },
            },
            React.createElement(BottomDock, {
              marqueeMode: ws.canvas.marqueeMode,
              selectedCount: ws.canvas.selectedCount,
              canvases: ws.canvas.canvases,
              activeCanvasId: ws.desktop.activeCanvasId,
              bundles: ws.canvas.bundles,
              galleryBusyId: ws.canvas.galleryBusyId,
              onViewportChange: ws.canvas.setViewport,
              onToggleMarqueeMode: handleToggleMarquee,
              onResetViewport: ws.canvas.handleResetViewport,
              onFitToView: handleFitToView,
              onAutoLayout: handleAutoLayout,
              onSelectCanvas: handleSelectCanvas,
              onCreateCanvas: handleCreateCanvas,
              onRenameCanvas: handleRenameCanvas,
              onDeleteCanvas: handleDeleteCanvas,
              onAddWidgetToCanvas: handleAddWidget,
              onRemoveWidgetFromCanvas: handleRemoveWidget,
              onInstallBuiltinWidget: handleInstallWidget,
              onInstallAllBuiltinWidgets: ws.canvas.handleInstallAllBuiltinWidgets,
            }),
          ),
          React.createElement(
            Profiler,
            {
              id: 'modals',
              onRender: () => {
                window.__probeCounts.appModals += 1;
              },
            },
            React.createElement(AppModals),
          ),
        );
      });

      ReactDOM.createRoot(document.getElementById('probe-root')).render(
        React.createElement(
          AppRuntimeProvider,
          { stores },
          React.createElement(
            AppWorkspaceProvider,
            { initialActiveEdge: null, initialFramelessGlass: false },
            React.createElement(ProbeCanvasArea),
          ),
        ),
      );
    </script>
  </body>
</html>`;

describe('L2/L3: Canvas Pan/Zoom DOM Fast Path, Topology Zero-Reflow & Render Isolation (#324)', () => {
  browserIt(
    'pans and zooms 16-card topology canvas smoothly with 0 overlay reflows, minimap sync, persistence, 0 FPS idle, and visual evidence',
    async () => {
      const screenshotDir = path.resolve(process.cwd(), 'test-results');

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 400 });

          const seed = build16CardTopologySeed();
          await page.evalJson(`(() => {
            const seed = ${JSON.stringify(seed)};
            localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'obsidian');
            localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
            localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.customWidgets));
            localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layoutsByCanvas));
            localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
            localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
            localStorage.removeItem(${JSON.stringify(PREVIEW_VIEWPORTS_KEY)});
            return true;
          })()`);

          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const ready = await page.waitFor<boolean>(
            `document.querySelectorAll('.hybrid-canvas-stage .widget-frame').length >= 16`,
          );
          expect(ready).toBe(true);
          await sleep(250);

          // Instrument Element.prototype.getBoundingClientRect & document.querySelector
          // to verify PulseOverlayCanvas causes 0 reflows during pan/zoom fast-path frames.
          await page.evalJson(`(() => {
            window.__reflowProbe = { cardBcr: 0, canvasBcr: 0, hudQuery: 0, active: false };
            const origBcr = Element.prototype.getBoundingClientRect;
            Element.prototype.getBoundingClientRect = function (...args) {
              if (window.__reflowProbe.active) {
                if (this.classList?.contains('widget-frame')) {
                  window.__reflowProbe.cardBcr += 1;
                } else if (this.classList?.contains('global-pulse-canvas')) {
                  window.__reflowProbe.canvasBcr += 1;
                }
              }
              return origBcr.apply(this, args);
            };
            const origQs = Document.prototype.querySelector;
            Document.prototype.querySelector = function (sel, ...rest) {
              if (
                window.__reflowProbe.active &&
                (sel === '.hud-brand-mark' || sel === '.hud-dock')
              ) {
                window.__reflowProbe.hudQuery += 1;
              }
              return origQs.call(this, sel, ...rest);
            };
            return true;
          })()`);

          // Find an empty point on the canvas to start mouse pan drag
          const emptyPt = await page.evalJson<{ x: number; y: number } | null>(`(() => {
            const root = document.querySelector('.hybrid-canvas-root');
            const blocked = Array.from(document.querySelectorAll('.widget-frame, .hud-dock, .bottom-dock, .canvas-minimap')).map((el) => {
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            });
            for (let y = 100; y <= 650; y += 20) {
              for (let x = 40; x <= 1220; x += 20) {
                const hits = blocked.some(
                  (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                );
                if (!hits && document.elementFromPoint(x, y) === root) {
                  return { x, y };
                }
              }
            }
            return null;
          })()`);
          expect(emptyPt).not.toBeNull();

          const beforePan = await page.evalJson<{
            transform: string;
            minimapVpX: number;
            minimapVpY: number;
            pulsePixels: number;
          }>(`(() => {
            const stage = document.querySelector('.hybrid-canvas-stage');
            const vp = document.querySelector('[data-testid="canvas-minimap-viewport"]');
            const c = document.querySelector('canvas.global-pulse-canvas');
            const ctx = c.getContext('2d');
            const data = ctx.getImageData(0, 0, c.width, c.height).data;
            let pulsePixels = 0;
            for (let i = 3; i < data.length; i += 4) if (data[i] > 0) pulsePixels++;
            return {
              transform: stage.style.transform,
              minimapVpX: Number(vp.getAttribute('x')),
              minimapVpY: Number(vp.getAttribute('y')),
              pulsePixels,
            };
          })()`);
          expect(beforePan.pulsePixels).toBeGreaterThan(100);

          // Enable probe and perform 10-step continuous mouse drag pan
          await page.evalJson(`(window.__reflowProbe.active = true)`);
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: emptyPt!.x,
            y: emptyPt!.y,
            button: 'left',
            buttons: 1,
            clickCount: 1,
          });
          for (let step = 1; step <= 10; step += 1) {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: emptyPt!.x - step * 18,
              y: emptyPt!.y - step * 10,
              button: 'left',
              buttons: 1,
            });
            await sleep(18);
          }

          const duringPan = await page.evalJson<{
            transform: string;
            hasStageInteracting: boolean;
            willChange: string;
            minimapVpX: number;
            minimapVpY: number;
            pulsePixels: number;
            reflowProbe: { cardBcr: number; canvasBcr: number; hudQuery: number };
          }>(`(() => {
            const stage = document.querySelector('.hybrid-canvas-stage');
            const vp = document.querySelector('[data-testid="canvas-minimap-viewport"]');
            const c = document.querySelector('canvas.global-pulse-canvas');
            const ctx = c.getContext('2d');
            const data = ctx.getImageData(0, 0, c.width, c.height).data;
            let pulsePixels = 0;
            for (let i = 3; i < data.length; i += 4) if (data[i] > 0) pulsePixels++;
            return {
              transform: stage.style.transform,
              hasStageInteracting: stage.classList.contains('is-stage-interacting'),
              willChange: getComputedStyle(stage).willChange,
              minimapVpX: Number(vp.getAttribute('x')),
              minimapVpY: Number(vp.getAttribute('y')),
              pulsePixels,
              reflowProbe: { ...window.__reflowProbe },
            };
          })()`);

          expect(duringPan.hasStageInteracting).toBe(true);
          expect(duringPan.willChange).toBe('transform');
          expect(parseTransform(duringPan.transform).x).toBeLessThan(-140);
          expect(parseTransform(duringPan.transform).y).toBeLessThan(-70);
          expect(duringPan.minimapVpX).toBeGreaterThan(beforePan.minimapVpX);
          expect(duringPan.minimapVpY).toBeGreaterThan(beforePan.minimapVpY);
          expect(duringPan.pulsePixels).toBeGreaterThan(100);
          // 0 getBoundingClientRect() / 0 document.querySelector() in PulseOverlayCanvas during pan
          expect(duringPan.reflowProbe.cardBcr).toBe(0);
          expect(duringPan.reflowProbe.canvasBcr).toBe(0);
          expect(duringPan.reflowProbe.hudQuery).toBe(0);

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: emptyPt!.x - 180,
            y: emptyPt!.y - 100,
            button: 'left',
            buttons: 0,
            clickCount: 1,
          });
          await sleep(260);

          const afterPanSettle = await page.evalJson<{
            hasStageInteracting: boolean;
            willChange: string;
            persisted: { offsetX: number; offsetY: number; scale: number };
            stageX: number;
            stageY: number;
          }>(`(() => {
            const stage = document.querySelector('.hybrid-canvas-stage');
            const raw = JSON.parse(localStorage.getItem(${JSON.stringify(PREVIEW_VIEWPORTS_KEY)}) || '{}');
            const m = /translate3d\\(([-\\d.]+)px,\\s*([-\\d.]+)px/.exec(stage.style.transform);
            return {
              hasStageInteracting: stage.classList.contains('is-stage-interacting'),
              willChange: getComputedStyle(stage).willChange,
              persisted: raw.default || { offsetX: 0, offsetY: 0, scale: 1 },
              stageX: m ? Number(m[1]) : 0,
              stageY: m ? Number(m[2]) : 0,
            };
          })()`);
          expect(afterPanSettle.hasStageInteracting).toBe(false);
          expect(afterPanSettle.willChange).toBe('auto');
          expect(afterPanSettle.persisted.offsetX).toBeCloseTo(afterPanSettle.stageX, 1);
          expect(afterPanSettle.persisted.offsetY).toBeCloseTo(afterPanSettle.stageY, 1);

          // Continuous trackpad wheel pan + pinch zoom down to summary (~0.45) to show all 16 cards + lineage
          await page.evalJson(`(() => {
            window.__reflowProbe = { cardBcr: 0, canvasBcr: 0, hudQuery: 0, active: true };
            return true;
          })()`);

          for (let i = 0; i < 10; i += 1) {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 640,
              y: 400,
              deltaX: 0,
              deltaY: 16,
              modifiers: 2,
            });
            await sleep(20);
          }
          await sleep(160);

          const afterWheelZoom = await page.evalJson<{
            scale: number;
            stageScaleVar: string;
            zoomReadout: string;
            rootLod: string | null;
            reflowProbe: { cardBcr: number; canvasBcr: number; hudQuery: number };
            persisted: { offsetX: number; offsetY: number; scale: number };
            hasStageInteracting: boolean;
          }>(`(() => {
            window.__reflowProbe.active = false;
            const root = document.querySelector('.hybrid-canvas-root');
            const stage = document.querySelector('.hybrid-canvas-stage');
            const raw = JSON.parse(localStorage.getItem(${JSON.stringify(PREVIEW_VIEWPORTS_KEY)}) || '{}');
            const scaleMatch = /scale\\(([-\\d.]+)\\)/.exec(stage.style.transform || '');
            return {
              scale: scaleMatch ? Number(scaleMatch[1]) : 1,
              stageScaleVar: stage.style.getPropertyValue('--ph-stage-scale'),
              zoomReadout: document.querySelector('.zoom-readout-btn')?.textContent?.trim() ?? '',
              rootLod: root?.getAttribute('data-zoom-lod') ?? null,
              reflowProbe: { ...window.__reflowProbe },
              persisted: raw.default || { offsetX: 0, offsetY: 0, scale: 1 },
              hasStageInteracting: stage.classList.contains('is-stage-interacting'),
            };
          })()`);

          expect(afterWheelZoom.scale).toBeLessThan(0.6);
          expect(Number(afterWheelZoom.stageScaleVar)).toBeCloseTo(afterWheelZoom.scale, 3);
          expect(afterWheelZoom.persisted.scale).toBeCloseTo(afterWheelZoom.scale, 3);
          expect(afterWheelZoom.reflowProbe.cardBcr).toBe(0);
          expect(afterWheelZoom.reflowProbe.canvasBcr).toBe(0);
          expect(afterWheelZoom.reflowProbe.hudQuery).toBe(0);

          // Wait for GPU interacting class cleanup & verify 0 FPS idle
          await sleep(240);
          const idleCheck = await page.evalJson<{
            hasStageInteracting: boolean;
            canvasRedrawsWhileIdle: number;
          }>(`(async () => {
            const stage = document.querySelector('.hybrid-canvas-stage');
            const c = document.querySelector('canvas.global-pulse-canvas');
            const ctx = c.getContext('2d');
            let canvasRedrawsWhileIdle = 0;
            const origClear = ctx.clearRect.bind(ctx);
            ctx.clearRect = function (...args) {
              canvasRedrawsWhileIdle += 1;
              return origClear(...args);
            };
            await new Promise((r) => setTimeout(r, 400));
            return {
              hasStageInteracting: stage.classList.contains('is-stage-interacting'),
              canvasRedrawsWhileIdle,
            };
          })()`);
          expect(idleCheck.hasStageInteracting).toBe(false);
          expect(idleCheck.canvasRedrawsWhileIdle).toBe(0);

          // Capture 16-card topology screenshot at zoomed-out summary/overview for PR visual evidence
          fs.mkdirSync(screenshotDir, { recursive: true });
          const shotZoomed = (await page.cdp.send('Page.captureScreenshot', {
            format: 'png',
          })) as { data: string };
          fs.writeFileSync(
            path.join(screenshotDir, 'issue-324-16cards-zoomed.png'),
            Buffer.from(shotZoomed.data, 'base64'),
          );

          // Reset to 100% and capture detail-view 16-card screenshot as well
          await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
          await sleep(320);
          const shotDetail = (await page.cdp.send('Page.captureScreenshot', {
            format: 'png',
          })) as { data: string };
          fs.writeFileSync(
            path.join(screenshotDir, 'issue-324-16cards-detail.png'),
            Buffer.from(shotDetail.data, 'base64'),
          );

          expect(page.errors).toEqual([]);
        });
      });
    },
    60_000,
  );

  browserIt(
    'maintains 0 extra React re-renders on AppWorkspace, AppHudHeader, BottomDock, and AppModals during active pan/zoom',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(async (page) => {
            await page.navigate(`${baseUrl}/__test_issue_324_render_probe.html`, {
              waitAfterLoadMs: 800,
            });

            const result = await page.evalJson<{
              before: Record<string, number>;
              duringPan: Record<string, number>;
              afterPanCommit: Record<string, number>;
              duringFastZoom: Record<string, number>;
              afterZoomCommit: Record<string, number>;
              stageTransform: string;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const snap = () => ({ ...window.__probeCounts });

              const before = snap();
              const store = window.__probeViewportStore;
              const ctrl = window.__probeCanvasCtrl;

              // 1. 10 frames of fast-path panning
              for (let i = 1; i <= 10; i++) {
                ctrl.applyFastPathViewport((prev) => ({ ...prev, offsetX: i * 15, offsetY: -i * 8 }));
              }
              await sleep(30);
              const duringPan = snap();

              // Commit pan
              ctrl.commitFastPathViewport();
              await sleep(30);
              const afterPanCommit = snap();

              // 2. 6 frames of fast-path zoom inside detail (1.0 -> 0.82)
              for (let i = 1; i <= 6; i++) {
                ctrl.applyFastPathViewport((prev) => ({ ...prev, scale: 1 - i * 0.03 }));
              }
              await sleep(30);
              const duringFastZoom = snap();

              // Commit zoom
              ctrl.commitFastPathViewport();
              await sleep(30);
              const afterZoomCommit = snap();

              return {
                before,
                duringPan,
                afterPanCommit,
                duringFastZoom,
                afterZoomCommit,
                stageTransform: document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '',
              };
            })()`);

            // During active pan & after pan commit: 0 re-renders everywhere in shell/HUD/dock/modals!
            expect(result.duringPan.workspaceShell - result.before.workspaceShell).toBe(0);
            expect(result.duringPan.hudHeader - result.before.hudHeader).toBe(0);
            expect(result.duringPan.bottomDock - result.before.bottomDock).toBe(0);
            expect(result.duringPan.appModals - result.before.appModals).toBe(0);

            expect(result.afterPanCommit.workspaceShell - result.before.workspaceShell).toBe(0);
            expect(result.afterPanCommit.hudHeader - result.before.hudHeader).toBe(0);
            expect(result.afterPanCommit.bottomDock - result.before.bottomDock).toBe(0);
            expect(result.afterPanCommit.appModals - result.before.appModals).toBe(0);

            // During active fast-path zoom: 0 re-renders on BottomDock, HUD, Modals, Workspace!
            expect(result.duringFastZoom.workspaceShell - result.afterPanCommit.workspaceShell).toBe(0);
            expect(result.duringFastZoom.hudHeader - result.afterPanCommit.hudHeader).toBe(0);
            expect(result.duringFastZoom.bottomDock - result.afterPanCommit.bottomDock).toBe(0);
            expect(result.duringFastZoom.appModals - result.afterPanCommit.appModals).toBe(0);

            // After zoom commit (100% -> 82%): HUD/Modals/Workspace/Cards still 0; BottomDock renders once for 82%
            expect(result.afterZoomCommit.workspaceShell - result.before.workspaceShell).toBe(0);
            expect(result.afterZoomCommit.hudHeader - result.before.hudHeader).toBe(0);
            expect(result.afterZoomCommit.appModals - result.before.appModals).toBe(0);
            expect(result.afterZoomCommit.widgetCard - result.before.widgetCard).toBe(0);
            expect(result.afterZoomCommit.acpCard - result.before.acpCard).toBe(0);
            expect(result.afterZoomCommit.bottomDock - result.duringFastZoom.bottomDock).toBe(1);

            expect(parseTransform(result.stageTransform).scale).toBeCloseTo(0.82, 2);
            expect(page.errors).toEqual([]);
          });
        },
        {
          plugins: [
            {
              name: 'issue-324-render-probe-harness',
              configureServer(server) {
                server.middlewares.use(
                  '/__test_issue_324_render_probe.html',
                  async (req, res, next) => {
                    if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                      next();
                      return;
                    }
                    const html = await server.transformIndexHtml(
                      '/__test_issue_324_render_probe.html',
                      RENDER_PROBE_HARNESS_HTML,
                    );
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                    res.end(html);
                  },
                );
              },
            },
          ],
        },
      );
    },
    45_000,
  );
});
