import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const STORE_ISOLATION_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="isolation-root"></div>
    <script type="module">
      import React, { Profiler, useCallback, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { App } from '/src/app/App.tsx';
      import { createAcpRuntimeStore } from '/src/features/agent/index.ts';
      import { AcpSessionCard } from '/src/features/agent/session/components/AcpSessionCard.tsx';
      import { createInitialAcpRuntimeState } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { reduceAcpEvent } from '/src/features/agent/timeline/model/acp-timeline/reducer.ts';
      import { AppHudHeader } from '/src/app/AppHudHeader.tsx';
      import { AppModals } from '/src/app/AppModals.tsx';
      import { CanvasWorkspace } from '/src/app/workspace/CanvasWorkspace.tsx';
      import { HybridCanvas } from '/src/app/workspace/HybridCanvas.tsx';
      import { WidgetCardFrame } from '/src/features/widgets/frame/WidgetCardFrame.tsx';
      import { I18nProvider } from '/src/shared/i18n/index.ts';
      import { createAppCoordinator } from '/src/app/appCoordinator.ts';
      import { AppRuntimeProvider } from '/src/app/AppRuntimeProvider.tsx';
      import { AppWorkspaceProvider, useAppWorkspace } from '/src/app/AppWorkspaceContext.tsx';
      import { createPulseFeedStore } from '/src/features/widgets/model/pulseFeedStore.ts';
      import { createWidgetRuntimeStore } from '/src/features/widgets/model/widgetRuntimeStore.ts';
      import { THEMES } from '/src/shared/theme/tokens.ts';

      window.__isolationCounters = {
        appShellWrapperRenders: 0,
        appWorkspaceRenders: 0,
        canvasHostRenders: 0,
        hybridCanvasRenders: 0,
        widgetRenders: { 'w-1': 0, 'w-2': 0 },
        acpRenders: { 'acp-1': 0, 'acp-2': 0 },
      };

      function makeBundle(id, x) {
        return {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id,
              name: 'Card ' + id,
              version: '1.0.0',
              author: 'test',
              renderer: 'schema',
              topics: ['topic.' + id],
              defaultSize: { w: 260, h: 160 },
              permissions: { network: [] },
              sources: [],
              actions: [],
              configSchema: {},
            },
            logicJs: '',
            viewJs: null,
            viewHtml: null,
          },
          state: null,
          layout: {
            canvasId: 'default',
            widgetId: id,
            x,
            y: 80,
            w: 260,
            h: 160,
            visible: true,
            zIndex: 1,
            pinned: false,
          },
          config: null,
          allowAiRead: true,
        };
      }

      function makeSession(sessionId, x) {
        return {
          sessionId,
          canvasId: 'default',
          title: 'Session ' + sessionId,
          engine: 'claude',
          command: null,
          args: [],
          cwd: '/tmp/repo',
          remoteSessionId: null,
          model: 'claude-sonnet',
          systemPrompt: null,
          parentSessionId: null,
          archived: false,
          x,
          y: 280,
          w: 360,
          h: 360,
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
        };
      }

      // Harness 1: Full AppWorkspaceProvider + real App shell components with render probe
      const appWidgetStore = createWidgetRuntimeStore();
      const appAcpStore = createAcpRuntimeStore();
      const appPulseStore = createPulseFeedStore();
      const appCoordinator = createAppCoordinator();
      window.__appStores = {
        widgetRuntimeStore: appWidgetStore,
        acpRuntimeStore: appAcpStore,
        pulseFeedStore: appPulseStore,
        coordinator: appCoordinator,
      };

      function AppWorkspaceRenderProbe() {
        const ws = useAppWorkspace();
        window.__isolationCounters.appWorkspaceRenders += 1;
        window.__latestAppBundles = ws.canvas.bundles;
        window.__latestAppSessions = ws.acpSessions.sessions;
        return React.createElement(
          I18nProvider,
          {
            localePreference: ws.desktop.localePreference,
            resolvedLocale: ws.desktop.resolvedLocale,
            onChangeLocalePreference: ws.handleChangeLocalePreference,
          },
          React.createElement(AppHudHeader),
          React.createElement(CanvasWorkspace),
          React.createElement(AppModals),
        );
      }

      function AppShellWrapper() {
        window.__isolationCounters.appShellWrapperRenders += 1;
        return React.createElement(App, {
          initialActiveEdge: null,
          initialFramelessGlass: false,
        });
      }

      // Harness 2: Store-backed HybridCanvas + individual profiled cards
      const cardWidgetStore = createWidgetRuntimeStore({
        'w-1': { title: 'Card 1', badge: 'v0' },
        'w-2': { title: 'Card 2', badge: 'v0' },
      });
      const cardAcpStore = createAcpRuntimeStore({
        'acp-1': createInitialAcpRuntimeState('running'),
        'acp-2': createInitialAcpRuntimeState('idle'),
      });
      const cardPulseStore = createPulseFeedStore();
      window.__cardStores = {
        widgetRuntimeStore: cardWidgetStore,
        acpRuntimeStore: cardAcpStore,
        pulseFeedStore: cardPulseStore,
      };

      const initialBundles = [makeBundle('w-1', 60), makeBundle('w-2', 360)];
      const initialSessions = [makeSession('acp-1', 60), makeSession('acp-2', 460)];
      const noop = () => {};
      const noopActionById = () => ({ ok: true });
      const EMPTY_SET = new Set();

      // Reading viewport.offsetX inside HybridCanvas's render body (toCssTransform) tracks HybridCanvas renders directly
      const trackedViewport = new Proxy(
        { offsetX: 0, offsetY: 0, scale: 1 },
        {
          get(target, prop, receiver) {
            if (prop === 'offsetX') {
              window.__isolationCounters.hybridCanvasRenders += 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );

      const ProfiledCanvasHost = React.memo(function ProfiledCanvasHost() {
        window.__isolationCounters.canvasHostRenders += 1;
        const [viewport, setViewport] = useState(trackedViewport);
        const handleResizeStart = useCallback(() => {}, []);

        return React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(HybridCanvas, {
            activeCanvasId: 'default',
            bundles: initialBundles,
            acpSessions: initialSessions,
            tokens: THEMES.obsidian,
            viewport,
            spaceHeld: false,
            windowHidden: false,
            lowPower: false,
            runningActionKey: null,
            lastActionOutcome: null,
            onViewportChange: setViewport,
            onChangeMarqueeMode: noop,
            onSpaceHeldChange: noop,
            onLayoutChange: noop,
            onOpenConfig: noop,
            onTriggerAction: noop,
            onTriggerActionById: noopActionById,
            onSandboxStateUpdate: noop,
            onRemixWidget: noop,
            onRemoveFromCanvas: noop,
            onExportWidget: noop,
            onDeleteWidget: noop,
          }),
          // Standalone per-card React.Profiler probes bound to the exact same stores
          React.createElement(
            Profiler,
            {
              id: 'w-1',
              onRender: () => {
                window.__isolationCounters.widgetRenders['w-1'] += 1;
              },
            },
            React.createElement(WidgetCardFrame, {
              bundle: initialBundles[0],
              widgetConfig: null,
              secretKeySet: EMPTY_SET,
              tokens: THEMES.obsidian,
              windowHidden: false,
              lowPower: false,
              cardPointerEventsEnabled: true,
              isSelected: false,
              dragPreview: null,
              resizingPreview: null,
              runningActionKey: null,
              lastActionOutcome: null,
              registerFrameRef: noop,
              onHoverWidget: noop,
              onShiftSelectPointerDown: noop,
              onDragStart: noop,
              onResizeStart: handleResizeStart,
              onOpenConfig: noop,
              onTriggerAction: noop,
              onTriggerActionById: noopActionById,
              onSandboxStateUpdate: noop,
              onRemixWidget: noop,
              onRemoveFromCanvas: noop,
              onExportWidget: noop,
              onDeleteWidget: noop,
            }),
          ),
          React.createElement(
            Profiler,
            {
              id: 'w-2',
              onRender: () => {
                window.__isolationCounters.widgetRenders['w-2'] += 1;
              },
            },
            React.createElement(WidgetCardFrame, {
              bundle: initialBundles[1],
              widgetConfig: null,
              secretKeySet: EMPTY_SET,
              tokens: THEMES.obsidian,
              windowHidden: false,
              lowPower: false,
              cardPointerEventsEnabled: true,
              isSelected: false,
              dragPreview: null,
              resizingPreview: null,
              runningActionKey: null,
              lastActionOutcome: null,
              registerFrameRef: noop,
              onHoverWidget: noop,
              onShiftSelectPointerDown: noop,
              onDragStart: noop,
              onResizeStart: handleResizeStart,
              onOpenConfig: noop,
              onTriggerAction: noop,
              onTriggerActionById: noopActionById,
              onSandboxStateUpdate: noop,
              onRemixWidget: noop,
              onRemoveFromCanvas: noop,
              onExportWidget: noop,
              onDeleteWidget: noop,
            }),
          ),
          React.createElement(
            Profiler,
            {
              id: 'acp-1',
              onRender: () => {
                window.__isolationCounters.acpRenders['acp-1'] += 1;
              },
            },
            React.createElement(AcpSessionCard, {
              session: initialSessions[0],
              isSelected: false,
              dragPreview: null,
              resizingPreview: null,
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
          React.createElement(
            Profiler,
            {
              id: 'acp-2',
              onRender: () => {
                window.__isolationCounters.acpRenders['acp-2'] += 1;
              },
            },
            React.createElement(AcpSessionCard, {
              session: initialSessions[1],
              isSelected: false,
              dragPreview: null,
              resizingPreview: null,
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
      });

      window.__streamAcp1CardChunk = (text) => {
        const prev = cardAcpStore.get('acp-1') ?? createInitialAcpRuntimeState('running');
        const next = reduceAcpEvent(prev, {
          sessionId: 'acp-1',
          kind: 'textChunk',
          text,
          ts: Date.now(),
        });
        cardAcpStore.set('acp-1', next);
      };

      const root = ReactDOM.createRoot(document.getElementById('isolation-root'));
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(
            AppRuntimeProvider,
            { stores: window.__appStores },
            React.createElement(
              AppWorkspaceProvider,
              { initialActiveEdge: null, initialFramelessGlass: false },
              React.createElement(AppWorkspaceRenderProbe),
            ),
          ),
          React.createElement(AppShellWrapper),
          React.createElement(
            AppRuntimeProvider,
            { stores: window.__cardStores },
            React.createElement(ProfiledCanvasHost),
          ),
        ),
      );
      window.__isolationMounted = true;
    </script>
  </body>
</html>`;

describe('Tier 2 Browser: Issue #194 External Store Render Isolation & Real App Zero-Regression', () => {
  browserIt(
    'achieves 0 re-renders on App, AppWorkspaceProvider, HybridCanvas, and unrelated cards during widget state & ACP stream updates',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(`${baseUrl}/__test_issue_194_store_isolation.html`, {
                waitAfterLoadMs: 800,
              });

              const result = await page.evalJson<{
                mounted: boolean;
                afterWidget: {
                  w1Text: string;
                  appShellDelta: number;
                  appWorkspaceDelta: number;
                  canvasHostDelta: number;
                  hybridCanvasDelta: number;
                  w1Delta: number;
                  w2Delta: number;
                  acp1Delta: number;
                  acp2Delta: number;
                };
                afterAcp: {
                  acp1Text: string;
                  appShellDelta: number;
                  appWorkspaceDelta: number;
                  canvasHostDelta: number;
                  hybridCanvasDelta: number;
                  w1Delta: number;
                  w2Delta: number;
                  acp1Delta: number;
                  acp2Delta: number;
                };
              }>(`(async () => {
                const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                const snap = () => ({
                  appShell: window.__isolationCounters.appShellWrapperRenders,
                  appWorkspace: window.__isolationCounters.appWorkspaceRenders,
                  canvasHost: window.__isolationCounters.canvasHostRenders,
                  hybridCanvas: window.__isolationCounters.hybridCanvasRenders,
                  w1: window.__isolationCounters.widgetRenders['w-1'],
                  w2: window.__isolationCounters.widgetRenders['w-2'],
                  acp1: window.__isolationCounters.acpRenders['acp-1'],
                  acp2: window.__isolationCounters.acpRenders['acp-2'],
                });

                // 1. Single widget state update + pulse emission in both real AppWorkspace & store-backed HybridCanvas
                const beforeWidget = snap();
                window.__cardStores.widgetRuntimeStore.setState('w-1', {
                  title: 'Card 1',
                  badge: 'LIVE-UPDATED',
                });
                const targetAppWidgetId =
                  Object.keys(window.__appStores.widgetRuntimeStore.getSnapshot())[0] ||
                  'com.pulsehub.pulse-radar';
                window.__appStores.widgetRuntimeStore.setState(targetAppWidgetId, {
                  title: 'Live App Radar',
                  badge: 'APP-ISOLATED',
                });
                window.__appStores.coordinator.emitPulseEvents([
                  {
                    topic: 'system.pulse',
                    payload: { value: 66 },
                    ts: Date.now(),
                    source: 'test:isolation',
                  },
                ]);
                await sleep(120);
                const afterWidgetSnap = snap();
                const w1Text = document.querySelector('[data-widget-id="w-1"]')?.textContent || '';

                // 2. Burst streaming deltas into acp-1 + real App preview ACP session
                const beforeAcp = snap();
                for (let i = 0; i < 20; i += 1) {
                  window.__streamAcp1CardChunk('T' + i + ' ');
                }
                const realAcpId =
                  Object.keys(window.__appStores.acpRuntimeStore.getSnapshot()).find(
                    (id) => id !== 'acp-drawer',
                  ) || 'acp-drawer';
                for (let i = 0; i < 15; i += 1) {
                  window.dispatchEvent(
                    new CustomEvent('pulse-hub:preview-acp-event', {
                      detail: {
                        sessionId: realAcpId,
                        kind: 'textChunk',
                        text: 'S' + i + ' ',
                        ts: Date.now() + i,
                      },
                    }),
                  );
                }
                await sleep(180);
                const afterAcpSnap = snap();
                const acp1Text =
                  document.querySelector('[data-session-id="acp-1"]')?.textContent || '';

                return {
                  mounted: window.__isolationMounted === true,
                  afterWidget: {
                    w1Text,
                    appShellDelta: afterWidgetSnap.appShell - beforeWidget.appShell,
                    appWorkspaceDelta: afterWidgetSnap.appWorkspace - beforeWidget.appWorkspace,
                    canvasHostDelta: afterWidgetSnap.canvasHost - beforeWidget.canvasHost,
                    hybridCanvasDelta: afterWidgetSnap.hybridCanvas - beforeWidget.hybridCanvas,
                    w1Delta: afterWidgetSnap.w1 - beforeWidget.w1,
                    w2Delta: afterWidgetSnap.w2 - beforeWidget.w2,
                    acp1Delta: afterWidgetSnap.acp1 - beforeWidget.acp1,
                    acp2Delta: afterWidgetSnap.acp2 - beforeWidget.acp2,
                  },
                  afterAcp: {
                    acp1Text,
                    appShellDelta: afterAcpSnap.appShell - beforeAcp.appShell,
                    appWorkspaceDelta: afterAcpSnap.appWorkspace - beforeAcp.appWorkspace,
                    canvasHostDelta: afterAcpSnap.canvasHost - beforeAcp.canvasHost,
                    hybridCanvasDelta: afterAcpSnap.hybridCanvas - beforeAcp.hybridCanvas,
                    w1Delta: afterAcpSnap.w1 - beforeAcp.w1,
                    w2Delta: afterAcpSnap.w2 - beforeAcp.w2,
                    acp1Delta: afterAcpSnap.acp1 - beforeAcp.acp1,
                    acp2Delta: afterAcpSnap.acp2 - beforeAcp.acp2,
                  },
                };
              })()`);

              expect(result.mounted).toBe(true);

              // Single widget update -> ONLY w-1 re-renders; App, AppWorkspaceProvider, HybridCanvas, w-2, acp-1, acp-2 stay at 0
              expect(result.afterWidget.w1Text).toContain('LIVE-UPDATED');
              expect(result.afterWidget.appShellDelta).toBe(0);
              expect(result.afterWidget.appWorkspaceDelta).toBe(0);
              expect(result.afterWidget.canvasHostDelta).toBe(0);
              expect(result.afterWidget.hybridCanvasDelta).toBe(0);
              expect(result.afterWidget.w1Delta).toBeGreaterThan(0);
              expect(result.afterWidget.w2Delta).toBe(0);
              expect(result.afterWidget.acp1Delta).toBe(0);
              expect(result.afterWidget.acp2Delta).toBe(0);

              // ACP streaming burst -> ONLY acp-1 re-renders; App, AppWorkspaceProvider, HybridCanvas, w-1, w-2, acp-2 stay at 0
              expect(result.afterAcp.acp1Text).toContain('T0 T1');
              expect(result.afterAcp.acp1Text).toContain('T19');
              expect(result.afterAcp.appShellDelta).toBe(0);
              expect(result.afterAcp.appWorkspaceDelta).toBe(0);
              expect(result.afterAcp.canvasHostDelta).toBe(0);
              expect(result.afterAcp.hybridCanvasDelta).toBe(0);
              expect(result.afterAcp.w1Delta).toBe(0);
              expect(result.afterAcp.w2Delta).toBe(0);
              expect(result.afterAcp.acp1Delta).toBeGreaterThan(0);
              expect(result.afterAcp.acp2Delta).toBe(0);
            },
            { viewport: { width: 1280, height: 800 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-194-store-isolation-harness',
              configureServer(server) {
                server.middlewares.use(
                  '/__test_issue_194_store_isolation.html',
                  async (req, res, next) => {
                    if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                      next();
                      return;
                    }
                    const html = await server.transformIndexHtml(
                      '/__test_issue_194_store_isolation.html',
                      STORE_ISOLATION_HARNESS_HTML,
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
    30_000,
  );
});
