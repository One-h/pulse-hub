import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const MEMO_AND_BATCH_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="perf-root"></div>
    <script type="module">
      import React, { useCallback, useRef, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { useAcpEventStream } from '/src/features/agent/session/hooks/useAcpEventStream.ts';
      import { hasAcpRecordPatchChanges } from '/src/features/agent/session/hooks/useAcpSessions.ts';
      import { createInitialAcpRuntimeState } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { HybridCanvas } from '/src/app/workspace/HybridCanvas.tsx';
      import { registerWidgetFrameExtension } from '/src/features/widgets/frame/frameExtensions.ts';
      import { I18nProvider } from '/src/shared/i18n/index.ts';
      import { THEMES } from '/src/shared/theme/tokens.ts';

      const tokens = THEMES.obsidian;

      window.__perfCounters = {
        widgetLivePulseReads: { 'w-1': 0, 'w-2': 0 },
        acpEngineReads: { 'acp-1': 0, 'acp-2': 0 },
        setRuntimeCalls: 0,
        setSessionsCalls: 0,
      };

      function trackWidgetState(id, raw) {
        return raw;
      }

      registerWidgetFrameExtension({
        id: 'test-perf-probe',
        priority: 999,
        renderHeaderBadges: (ctx) => {
          if (ctx.widgetId in window.__perfCounters.widgetLivePulseReads) {
            window.__perfCounters.widgetLivePulseReads[ctx.widgetId] += 1;
          }
          return null;
        },
      });

      function trackAcpSession(raw) {
        return new Proxy(raw, {
          get(target, prop, receiver) {
            if (prop === 'engine') {
              window.__perfCounters.acpEngineReads[raw.sessionId] += 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        });
      }

      function makeBundle(id, x) {
        return {
          package: {
            manifest: {
              id,
              name: 'Card ' + id,
              version: '1.0.0',
              renderer: 'schema',
              topics: ['topic.' + id],
              defaultSize: { w: 260, h: 160 },
              permissions: { network: [] },
              sources: [],
              actions: [],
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
        return trackAcpSession({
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
        });
      }

      const initialBundles = [makeBundle('w-1', 60), makeBundle('w-2', 360)];
      const initialSessions = [makeSession('acp-1', 60), makeSession('acp-2', 460)];

      function Harness() {
        const [bundles] = useState(initialBundles);
        const [states, setStates] = useState(() => ({
          'w-1': trackWidgetState('w-1', { title: 'Widget 1', badge: 'v0' }),
          'w-2': trackWidgetState('w-2', { title: 'Widget 2', badge: 'v0' }),
        }));
        const [sessions, setSessionsRaw] = useState(initialSessions);
        const [runtimeById, setRuntimeByIdRaw] = useState(() => ({
          'acp-1': createInitialAcpRuntimeState('running'),
          'acp-2': createInitialAcpRuntimeState('idle'),
        }));
        const [viewport, setViewport] = useState({ offsetX: 0, offsetY: 0, scale: 1 });

        const sessionsRef = useRef(sessions);
        sessionsRef.current = sessions;
        const runtimeRef = useRef(runtimeById);
        const activeCanvasIdRef = useRef('default');
        const activeCanvasNameRef = useRef('Default');
        const onEmitPulseEventsRef = useRef(undefined);
        const loadSessionsRef = useRef(async () => {});
        const cancelledPreviewRef = useRef(new Set());
        const suppressAutoQueueRef = useRef(new Set());

        const setRuntimeById = useCallback((updater) => {
          window.__perfCounters.setRuntimeCalls += 1;
          setRuntimeByIdRaw(updater);
        }, []);

        const findSessionRecord = useCallback(
          (sid) => sessionsRef.current.find((s) => s.sessionId === sid) ?? null,
          [],
        );

        const syncRecordState = useCallback(
          (sid, patch) => {
            const cur = findSessionRecord(sid);
            if (!cur || !hasAcpRecordPatchChanges(cur, patch)) return;
            window.__perfCounters.setSessionsCalls += 1;
            setSessionsRaw((prev) => {
              const next = prev.map((rec) =>
                rec.sessionId === sid ? trackAcpSession({ ...rec, ...patch, updatedAt: Date.now() }) : rec,
              );
              sessionsRef.current = next;
              return next;
            });
          },
          [findSessionRecord],
        );

        const stream = useAcpEventStream({
          sessionsRef,
          runtimeRef,
          setRuntimeById,
          activeCanvasIdRef,
          activeCanvasNameRef,
          onEmitPulseEventsRef,
          loadSessionsRef,
          cancelledPreviewRef,
          suppressAutoQueueRef,
          findSessionRecord,
          syncRecordState,
        });

        const noop = useCallback(() => {}, []);
        const noopActionById = useCallback(() => ({ ok: true }), []);

        window.__updateWidget1 = (badge) => {
          setStates((prev) => ({
            ...prev,
            'w-1': trackWidgetState('w-1', { title: 'Widget 1', badge }),
          }));
        };
        window.__emitAcpEvent = (ev) => stream.handleStreamEvent(ev);
        window.__getRuntimeRefText = (sid) => {
          const item = runtimeRef.current[sid]?.items.find((i) => i.kind === 'assistant');
          return item?.kind === 'assistant' ? item.text : '';
        };
        window.__getRuntimeRefStatus = (sid) => runtimeRef.current[sid]?.status ?? null;

        return React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(HybridCanvas, {
            activeCanvasId: 'default',
            bundles,
            acpSessions: sessions,
            acpRuntimeById: runtimeById,
            states,
            tokens,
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
        );
      }

      ReactDOM.createRoot(document.getElementById('perf-root')).render(
        React.createElement(Harness),
      );
    </script>
  </body>
</html>`;

describe('L2/L3: ACP Stream Batching & Canvas Card React.memo Render Isolation (Issue #192)', () => {
  browserIt(
    'isolates unrelated WidgetCardFrame and AcpSessionCard renders on single-card state update and 50-chunk ACP stream',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(`${baseUrl}/__test_issue_192_memo_batch.html`, {
                waitAfterLoadMs: 500,
              });

              const result = await page.evalJson<{
                afterWidget1Update: {
                  w1Delta: number;
                  w2Delta: number;
                  acp1Delta: number;
                  acp2Delta: number;
                  w1Badge: string | null;
                };
                during50Chunks: {
                  refTextComplete: boolean;
                  domTextComplete: boolean;
                  runtimeCommits: number;
                  sessionsCommits: number;
                  w1Delta: number;
                  w2Delta: number;
                  acp1Delta: number;
                  acp2Delta: number;
                };
                afterTurnFinished: {
                  statusImmediate: string | null;
                  domStatus: string | null;
                  sessionsCommitsDelta: number;
                  w1Delta: number;
                  w2Delta: number;
                  acp2Delta: number;
                };
              }>(`(async () => {
                const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                const snap = () => ({
                  w1: window.__perfCounters.widgetLivePulseReads['w-1'],
                  w2: window.__perfCounters.widgetLivePulseReads['w-2'],
                  acp1: window.__perfCounters.acpEngineReads['acp-1'],
                  acp2: window.__perfCounters.acpEngineReads['acp-2'],
                  runtimeCalls: window.__perfCounters.setRuntimeCalls,
                  sessionsCalls: window.__perfCounters.setSessionsCalls,
                });

                // 1. Update only w-1 state -> w-2, acp-1, acp-2 must have 0 re-renders
                const beforeW1 = snap();
                window.__updateWidget1('v1');
                await sleep(50);
                const afterW1 = snap();
                const w1Card = document.querySelector('[data-widget-id="w-1"]');
                const w1Badge = w1Card?.querySelector('.schema-card-badge')?.textContent ?? null;

                // 2. Push 50 streaming textChunk deltas into acp-1
                const beforeStream = snap();
                const expectedParts = [];
                for (let i = 0; i < 50; i += 1) {
                  const tok = '[t' + i + ']';
                  expectedParts.push(tok);
                  window.__emitAcpEvent({
                    sessionId: 'acp-1',
                    kind: 'textChunk',
                    text: tok,
                    ts: 2000 + i,
                  });
                }
                const expectedText = expectedParts.join('');
                const refTextComplete = window.__getRuntimeRefText('acp-1') === expectedText;
                await sleep(80);
                const afterStream = snap();
                const acp1Card = document.querySelector('[data-session-id="acp-1"]');
                const domTextComplete = (acp1Card?.textContent ?? '').includes('[t49]') &&
                  (acp1Card?.textContent ?? '').includes('[t0]');

                // 3. Critical turnFinished flushes synchronously and updates status
                const beforeFinish = snap();
                window.__emitAcpEvent({
                  sessionId: 'acp-1',
                  kind: 'turnFinished',
                  stopReason: 'end_turn',
                  ts: 3000,
                });
                const statusImmediate = window.__getRuntimeRefStatus('acp-1');
                await sleep(30);
                const afterFinish = snap();
                const domStatus = acp1Card?.getAttribute('data-acp-status') ?? null;

                return {
                  afterWidget1Update: {
                    w1Delta: afterW1.w1 - beforeW1.w1,
                    w2Delta: afterW1.w2 - beforeW1.w2,
                    acp1Delta: afterW1.acp1 - beforeW1.acp1,
                    acp2Delta: afterW1.acp2 - beforeW1.acp2,
                    w1Badge,
                  },
                  during50Chunks: {
                    refTextComplete,
                    domTextComplete,
                    runtimeCommits: afterStream.runtimeCalls - beforeStream.runtimeCalls,
                    sessionsCommits: afterStream.sessionsCalls - beforeStream.sessionsCalls,
                    w1Delta: afterStream.w1 - beforeStream.w1,
                    w2Delta: afterStream.w2 - beforeStream.w2,
                    acp1Delta: afterStream.acp1 - beforeStream.acp1,
                    acp2Delta: afterStream.acp2 - beforeStream.acp2,
                  },
                  afterTurnFinished: {
                    statusImmediate,
                    domStatus,
                    sessionsCommitsDelta: afterFinish.sessionsCalls - beforeFinish.sessionsCalls,
                    w1Delta: afterFinish.w1 - beforeFinish.w1,
                    w2Delta: afterFinish.w2 - beforeFinish.w2,
                    acp2Delta: afterFinish.acp2 - beforeFinish.acp2,
                  },
                };
              })()`);

              // Single widget state update isolates all other cards (0 renders)
              expect(result.afterWidget1Update.w1Delta).toBeGreaterThan(0);
              expect(result.afterWidget1Update.w1Badge).toBe('v1');
              expect(result.afterWidget1Update.w2Delta).toBe(0);
              expect(result.afterWidget1Update.acp1Delta).toBe(0);
              expect(result.afterWidget1Update.acp2Delta).toBe(0);

              // 50 streaming chunks converge into 1 batched commit, 0 setSessions, 0 unrelated card renders
              expect(result.during50Chunks.refTextComplete).toBe(true);
              expect(result.during50Chunks.domTextComplete).toBe(true);
              expect(result.during50Chunks.runtimeCommits).toBe(1);
              expect(result.during50Chunks.sessionsCommits).toBe(0);
              expect(result.during50Chunks.w1Delta).toBe(0);
              expect(result.during50Chunks.w2Delta).toBe(0);
              expect(result.during50Chunks.acp1Delta).toBeGreaterThan(0);
              expect(result.during50Chunks.acp2Delta).toBe(0);

              // Critical turnFinished commits immediately and still isolates unrelated cards
              expect(result.afterTurnFinished.statusImmediate).toBe('done');
              expect(result.afterTurnFinished.domStatus).toBe('done');
              expect(result.afterTurnFinished.sessionsCommitsDelta).toBe(1);
              expect(result.afterTurnFinished.w1Delta).toBe(0);
              expect(result.afterTurnFinished.w2Delta).toBe(0);
              expect(result.afterTurnFinished.acp2Delta).toBe(0);
            },
            { viewport: { width: 1280, height: 800 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-192-memo-batch-harness',
              configureServer(server) {
                server.middlewares.use('/__test_issue_192_memo_batch.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__test_issue_192_memo_batch.html',
                    MEMO_AND_BATCH_HARNESS_HTML,
                  );
                  res.setHeader('Content-Type', 'text/html; charset=utf-8');
                  res.end(html);
                });
              },
            },
          ],
        },
      );
    },
    30_000,
  );
});
