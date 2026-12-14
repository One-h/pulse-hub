import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer, type HeadlessPageSession } from '../helpers/headlessChrome';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_318_SCREENSHOTS === '1';

async function captureScreenshotIfEnabled(page: HeadlessPageSession, fileName: string) {
  if (!CAPTURE_SCREENSHOTS) return;
  const dir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(dir, { recursive: true });
  const shot = await page.cdp.send<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  fs.writeFileSync(path.join(dir, fileName), Buffer.from(shot.data, 'base64'));
}

const CARD_HISTORY_HARNESS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/src/app/styles.css" />
    <link rel="stylesheet" href="/src/shared/theme/tokens.css" />
    <link rel="stylesheet" href="/src/shared/theme/base.css" />
    <link rel="stylesheet" href="/src/features/canvas/components/modals.css" />
    <link rel="stylesheet" href="/src/features/agent/session/components/acp-session-card.css" />
    <style>
      html, body, #root {
        margin: 0;
        padding: 0;
        width: 100vw;
        height: 100vh;
        overflow: hidden;
        background: var(--ph-canvas-bg);
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React, { useCallback, useMemo, useRef, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import {
        AcpFocusModal,
        AcpRuntimeStoreContext,
        createAcpRuntimeStore,
      } from '/src/features/agent/index.ts';
      import { useAcpSessionRuntime } from '/src/features/agent/session/model/acpRuntimeStore.ts';
      import {
        createInitialAcpRuntimeState,
        prependEarlierTimelinePage,
      } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { HybridCanvas } from '/src/app/workspace/HybridCanvas.tsx';
      import { I18nProvider } from '/src/shared/i18n/index.ts';
      import { THEMES } from '/src/shared/theme/tokens.ts';

      // 160 total entries:
      // - initial window: seq 111..160 (50 items -> 20 folded locally behind card batch button)
      // - page 1: seq 61..110 (50 items, hasMore: true)
      // - page 2: seq 1..60 (60 items, hasMore: false)
      const ALL_ENTRIES = Array.from({ length: 160 }, (_, idx) => {
        const seq = idx + 1;
        const isUser = seq % 2 === 1;
        return {
          id: 'seq-' + seq,
          seq,
          kind: isUser ? 'user' : 'assistant',
          text: isUser
            ? 'Prompt #' + seq + ' — verify card pagination anchor stability'
            : 'Assistant reply #' + seq + ' — history block rendered in canvas card',
          ts: 1700000000000 + seq * 1000,
        };
      });

      const INITIAL_ENTRIES = ALL_ENTRIES.slice(110).map((e) => ({
        id: e.id,
        kind: e.kind,
        text: e.text,
        ts: e.ts,
      }));

      const SESSION = {
        sessionId: 'acp-card-318',
        canvasId: 'default',
        title: '卡片分页加载回归验证',
        engine: 'codex',
        cwd: '/Users/dev/pulse-hub',
        x: 340,
        y: 64,
        w: 520,
        h: 480,
        visible: true,
        zIndex: 2,
        status: 'done',
        timeline: INITIAL_ENTRIES,
        totalTimelineCount: 160,
        hasMoreHistory: true,
        oldestTimelineSeq: 111,
        createdAt: 1700000000000,
        updatedAt: 1700000160000,
      };

      const store = createAcpRuntimeStore({
        [SESSION.sessionId]: createInitialAcpRuntimeState('done', null, INITIAL_ENTRIES, {
          totalTimelineCount: 160,
          hasMoreHistory: true,
          oldestTimelineSeq: 111,
        }),
      });

      function Harness() {
        const [viewport, setViewport] = useState({ offsetX: 0, offsetY: 0, scale: 1 });
        const [focusSessionId, setFocusSessionId] = useState(null);
        const loadCountRef = useRef(0);

        const handleLoadEarlier = useCallback(async (sid) => {
          const cur = store.get(sid);
          if (!cur || !cur.hasMoreHistory || cur.loadingEarlierHistory) return;
          loadCountRef.current += 1;
          store.set(sid, { ...cur, loadingEarlierHistory: true });
          await new Promise((r) => setTimeout(r, 35));
          const latest = store.get(sid);
          if (!latest) return;
          const beforeSeq = latest.oldestTimelineSeq ?? 111;
          const batchSize = beforeSeq === 111 ? 50 : 60;
          const older = ALL_ENTRIES.filter((e) => e.seq < beforeSeq).slice(-batchSize);
          const hasMore = older.length > 0 && older[0].seq > 1;
          store.set(
            sid,
            prependEarlierTimelinePage(latest, {
              sessionId: sid,
              entries: older,
              totalCount: ALL_ENTRIES.length,
              hasMore,
              oldestSeq: older[0]?.seq ?? null,
              newestSeq: older[older.length - 1]?.seq ?? null,
            }),
          );
        }, []);

        const noop = useCallback(() => {}, []);
        const acpSessions = useMemo(() => [SESSION], []);
        const emptyBundles = useMemo(() => [], []);
        const liveRuntime = useAcpSessionRuntime(SESSION.sessionId, store);

        window.__getCardHistoryState = () => {
          const cur = store.get(SESSION.sessionId);
          return {
            loadCalls: loadCountRef.current,
            itemCount: cur?.items.length ?? 0,
            firstId: cur?.items[0]?.id ?? null,
            lastId: cur?.items[cur.items.length - 1]?.id ?? null,
            hasMoreHistory: Boolean(cur?.hasMoreHistory),
            oldestTimelineSeq: cur?.oldestTimelineSeq ?? null,
            loadingEarlierHistory: Boolean(cur?.loadingEarlierHistory),
          };
        };

        void liveRuntime;

        return React.createElement(
          AcpRuntimeStoreContext.Provider,
          { value: store },
          React.createElement(
            I18nProvider,
            { initialPreference: 'zh-CN' },
            React.createElement(
              React.Fragment,
              null,
              React.createElement(HybridCanvas, {
                activeCanvasId: 'default',
                activeCanvasName: '默认画布',
                bundles: emptyBundles,
                acpSessions,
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
                onTriggerActionById: () => ({ ok: true }),
                onSandboxStateUpdate: noop,
                onRemixWidget: noop,
                onRemoveFromCanvas: noop,
                onExportWidget: noop,
                onDeleteWidget: noop,
                onOpenAcpFocus: (sid) => setFocusSessionId(sid),
                onSendAcpPrompt: noop,
                onCancelAcpTurn: noop,
                onRespondPermission: noop,
                onRemoveAcpQueuedPrompt: noop,
                onLoadEarlierAcpHistory: handleLoadEarlier,
              }),
              focusSessionId
                ? React.createElement(AcpFocusModal, {
                    session: SESSION,
                    activeCanvasId: 'default',
                    activeCanvasName: '默认画布',
                    onClose: () => setFocusSessionId(null),
                    onSendPrompt: noop,
                    onCancelTurn: noop,
                    onRespondPermission: noop,
                    onRemoveQueuedPrompt: noop,
                    onLoadEarlierHistory: handleLoadEarlier,
                  })
                : null,
            ),
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));
      window.__cardHarnessReady = true;
    </script>
  </body>
</html>`;

const FOCUS_HISTORY_HARNESS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/src/shared/theme/tokens.css" />
    <link rel="stylesheet" href="/src/shared/theme/base.css" />
    <link rel="stylesheet" href="/src/features/canvas/components/modals.css" />
    <link rel="stylesheet" href="/src/features/agent/session/components/acp-session-card.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React, { useCallback, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { AcpFocusModal } from '/src/features/agent/index.ts';
      import {
        createInitialAcpRuntimeState,
        prependEarlierTimelinePage,
      } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { I18nProvider } from '/src/shared/i18n/index.ts';

      const ALL_ENTRIES = Array.from({ length: 160 }, (_, idx) => {
        const seq = idx + 1;
        const isUser = seq % 2 === 1;
        return {
          id: 'seq-' + seq,
          seq,
          kind: isUser ? 'user' : 'assistant',
          text: isUser ? 'Prompt #' + seq + ' — check build' : 'Assistant reply #' + seq + ' — verified',
          ts: 1700000000000 + seq * 1000,
        };
      });

      const initialWindowItems = ALL_ENTRIES.slice(80).map((e) => ({
        id: e.id,
        kind: e.kind,
        text: e.text,
        ts: e.ts,
      }));

      const session = {
        sessionId: 'acp-long-193',
        canvasId: 'default',
        title: 'GitHub 巡查调度',
        engine: 'codex',
        cwd: '/Users/dev/pulse-hub',
        x: 60,
        y: 80,
        w: 360,
        h: 440,
        visible: true,
        zIndex: 1,
        status: 'done',
        timeline: initialWindowItems,
        totalTimelineCount: 160,
        hasMoreHistory: true,
        oldestTimelineSeq: 81,
        createdAt: 1700000000000,
        updatedAt: 1700000160000,
      };

      function Harness() {
        const [runtime, setRuntime] = useState(() =>
          createInitialAcpRuntimeState('done', null, initialWindowItems, {
            totalTimelineCount: 160,
            hasMoreHistory: true,
            oldestTimelineSeq: 81,
          }),
        );

        const handleLoadEarlier = useCallback(async () => {
          setRuntime((prev) => ({ ...prev, loadingEarlierHistory: true }));
          await new Promise((r) => setTimeout(r, 30));
          setRuntime((prev) => {
            const beforeSeq = prev.oldestTimelineSeq ?? 81;
            const older = ALL_ENTRIES.filter((e) => e.seq < beforeSeq).slice(-80);
            const hasMore = older.length > 0 && older[0].seq > 1;
            return prependEarlierTimelinePage(prev, {
              sessionId: session.sessionId,
              entries: older,
              totalCount: ALL_ENTRIES.length,
              hasMore,
              oldestSeq: older[0]?.seq ?? null,
              newestSeq: older[older.length - 1]?.seq ?? null,
            });
          });
        }, []);

        window.__getRuntimeSummary = () => ({
          itemCount: runtime.items.length,
          firstId: runtime.items[0]?.id ?? null,
          lastId: runtime.items[runtime.items.length - 1]?.id ?? null,
          hasMoreHistory: Boolean(runtime.hasMoreHistory),
          oldestTimelineSeq: runtime.oldestTimelineSeq ?? null,
          totalTimelineCount: runtime.totalTimelineCount ?? null,
        });

        return React.createElement(
          I18nProvider,
          { initialPreference: 'zh-CN' },
          React.createElement(AcpFocusModal, {
            session,
            runtime,
            activeCanvasId: 'default',
            activeCanvasName: '默认画布',
            onClose: () => {},
            onSendPrompt: () => {},
            onCancelTurn: () => {},
            onRespondPermission: () => {},
            onRemoveQueuedPrompt: () => {},
            onLoadEarlierHistory: handleLoadEarlier,
          }),
        );
      }

      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));
      window.__harnessReady = true;
    </script>
  </body>
</html>`;

describe('ACP Focus modal on-demand earlier history pagination (browser)', () => {
  browserIt(
    'loads earlier paginated history in Focus modal and updates remaining count cleanly',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(`${baseUrl}/__acp-history-harness.html`, {
                waitAfterLoadMs: 300,
              });

              const before = await page.evalJson<{
                btnExists: boolean;
                btnText: string;
                remainingAttr: string | null;
                summary: {
                  itemCount: number;
                  firstId: string | null;
                  lastId: string | null;
                  hasMoreHistory: boolean;
                  oldestTimelineSeq: number | null;
                };
              }>(`(async () => {
                const deadline = Date.now() + 5000;
                while (!window.__harnessReady && Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 25));
                }
                const scrollEl = document.querySelector('.acp-focus-modal .acp-timeline-scroll');
                if (scrollEl) {
                  scrollEl.scrollTop = 0;
                  scrollEl.dispatchEvent(new Event('scroll'));
                }
                await new Promise((r) => setTimeout(r, 60));
                const btn = document.querySelector('[data-testid="acp-load-earlier-history-btn"]');
                return {
                  btnExists: Boolean(btn),
                  btnText: btn?.textContent?.trim() ?? '',
                  remainingAttr: btn?.getAttribute('data-remaining-count') ?? null,
                  summary: window.__getRuntimeSummary(),
                };
              })()`);

              expect(before.btnExists).toBe(true);
              expect(before.remainingAttr).toBe('80');
              expect(before.btnText).toContain('80');
              expect(before.summary.itemCount).toBe(80);
              expect(before.summary.firstId).toBe('seq-81');
              expect(before.summary.lastId).toBe('seq-160');
              expect(before.summary.hasMoreHistory).toBe(true);

              const after = await page.evalJson<{
                btnExists: boolean;
                summary: {
                  itemCount: number;
                  firstId: string | null;
                  lastId: string | null;
                  hasMoreHistory: boolean;
                  oldestTimelineSeq: number | null;
                };
              }>(`(async () => {
                const btn = document.querySelector('[data-testid="acp-load-earlier-history-btn"]');
                btn.click();
                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  if (window.__getRuntimeSummary().itemCount === 160) break;
                  await new Promise((r) => setTimeout(r, 25));
                }
                await new Promise((r) => setTimeout(r, 40));
                return {
                  btnExists: Boolean(document.querySelector('[data-testid="acp-load-earlier-history-btn"]')),
                  summary: window.__getRuntimeSummary(),
                };
              })()`);

              expect(after.summary.itemCount).toBe(160);
              expect(after.summary.firstId).toBe('seq-1');
              expect(after.summary.lastId).toBe('seq-160');
              expect(after.summary.hasMoreHistory).toBe(false);
              expect(after.summary.oldestTimelineSeq).toBe(1);
              expect(after.btnExists).toBe(false);
              expect(page.errors).toEqual([]);
            },
            { viewport: { width: 1280, height: 840, deviceScaleFactor: 1 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-193-focus-history-harness',
              configureServer(server) {
                server.middlewares.use('/__acp-history-harness.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__acp-history-harness.html',
                    FOCUS_HISTORY_HARNESS_HTML,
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

describe('ACP Canvas Card (non-focus) on-demand earlier history pagination (browser)', () => {
  browserIt(
    'loads paginated earlier history directly on AcpSessionCard, preserves scroll anchor, hides button at end, and shares store with Focus modal',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(`${baseUrl}/__acp-card-history-harness.html`, {
                waitAfterLoadMs: 300,
              });

              // 1. Wait for card mount, unfold local 20-item batch, and verify remote pagination button becomes visible at top
              const readyForRemote = await page.evalJson<{
                initialHiddenCount: string | null;
                localBtnGone: boolean;
                remoteBtnExists: boolean;
                remoteBtnText: string;
                remainingAttr: string | null;
                hiddenAfterUnfold: string | null;
                mountedCount: number;
                anchorBeforeTop: number;
                scrollTopBefore: number;
              }>(`(async () => {
                const deadline = Date.now() + 5000;
                while (!window.__cardHarnessReady && Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 25));
                }
                const card = document.querySelector('[data-session-id="acp-card-318"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                const initialHiddenCount = scrollEl.getAttribute('data-hidden-count');

                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 60));

                const localBtn = card.querySelector('[data-testid="acp-load-earlier-btn"]');
                localBtn.click();
                await new Promise((r) => setTimeout(r, 80));

                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 60));

                const remoteBtn = card.querySelector('[data-testid="acp-load-earlier-history-btn"]');
                const anchorEl = card.querySelector('[data-block-id="seq-111"]');
                return {
                  initialHiddenCount,
                  localBtnGone: !card.querySelector('[data-testid="acp-load-earlier-btn"]'),
                  remoteBtnExists: Boolean(remoteBtn),
                  remoteBtnText: remoteBtn?.textContent?.trim() ?? '',
                  remainingAttr: remoteBtn?.getAttribute('data-remaining-count') ?? null,
                  hiddenAfterUnfold: scrollEl.getAttribute('data-hidden-count'),
                  mountedCount: card.querySelectorAll('.acp-timeline-item').length,
                  anchorBeforeTop: anchorEl ? anchorEl.getBoundingClientRect().top : -9999,
                  scrollTopBefore: scrollEl.scrollTop,
                };
              })()`);

              expect(readyForRemote.initialHiddenCount).toBe('20');
              expect(readyForRemote.localBtnGone).toBe(true);
              expect(readyForRemote.hiddenAfterUnfold).toBe('0');
              expect(readyForRemote.mountedCount).toBe(50);
              expect(readyForRemote.remoteBtnExists).toBe(true);
              expect(readyForRemote.remainingAttr).toBe('110');
              expect(readyForRemote.remoteBtnText).toContain('80');

              await captureScreenshotIfEnabled(page, 'issue-318-card-load-earlier-btn.png');

              // 2. Click remote load-earlier page 1 -> prepends seq 61..110, keeps reading anchor & stays non-sticky
              const afterPage1 = await page.evalJson<{
                mountedCount: number;
                hiddenAfterPage1: string | null;
                stickyAfterPage1: string | null;
                scrollTopAfterPage1: number;
                nearBottomAfterPage1: boolean;
                anchorIdMatched: boolean;
                anchorDeltaPx: number;
                hasSeq61: boolean;
                remoteBtnStillExists: boolean;
                remainingAfterPage1: string | null;
                summary: {
                  loadCalls: number;
                  itemCount: number;
                  firstId: string | null;
                  hasMoreHistory: boolean;
                  oldestTimelineSeq: number | null;
                };
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="acp-card-318"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                card.querySelector('[data-testid="acp-load-earlier-history-btn"]').click();

                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  if (window.__getCardHistoryState().itemCount === 100) break;
                  await new Promise((r) => setTimeout(r, 25));
                }
                await new Promise((r) => setTimeout(r, 80));

                const anchorEl = card.querySelector('[data-block-id="seq-111"]');
                const anchorAfterTop = anchorEl ? anchorEl.getBoundingClientRect().top : -9999;
                const remoteBtn = card.querySelector('[data-testid="acp-load-earlier-history-btn"]');
                const distFromBottom =
                  scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
                return {
                  mountedCount: card.querySelectorAll('.acp-timeline-item').length,
                  hiddenAfterPage1: scrollEl.getAttribute('data-hidden-count'),
                  stickyAfterPage1: scrollEl.getAttribute('data-sticky-bottom'),
                  scrollTopAfterPage1: scrollEl.scrollTop,
                  nearBottomAfterPage1: distFromBottom <= 40,
                  anchorIdMatched: Boolean(anchorEl),
                  anchorDeltaPx: Math.abs(anchorAfterTop - ${readyForRemote.anchorBeforeTop}),
                  hasSeq61: Boolean(card.querySelector('[data-block-id="seq-61"]')),
                  remoteBtnStillExists: Boolean(remoteBtn),
                  remainingAfterPage1: remoteBtn?.getAttribute('data-remaining-count') ?? null,
                  summary: window.__getCardHistoryState(),
                };
              })()`);

              expect(afterPage1.summary.loadCalls).toBe(1);
              expect(afterPage1.summary.itemCount).toBe(100);
              expect(afterPage1.summary.firstId).toBe('seq-61');
              expect(afterPage1.summary.hasMoreHistory).toBe(true);
              expect(afterPage1.summary.oldestTimelineSeq).toBe(61);
              expect(afterPage1.mountedCount).toBe(100);
              expect(afterPage1.hiddenAfterPage1).toBe('0');
              expect(afterPage1.hasSeq61).toBe(true);
              expect(afterPage1.stickyAfterPage1).toBe('false');
              expect(afterPage1.nearBottomAfterPage1).toBe(false);
              expect(afterPage1.scrollTopAfterPage1).toBeGreaterThan(200);
              expect(afterPage1.anchorIdMatched).toBe(true);
              expect(afterPage1.anchorDeltaPx).toBeLessThanOrEqual(4);
              expect(afterPage1.remoteBtnStillExists).toBe(true);
              expect(afterPage1.remainingAfterPage1).toBe('60');

              // 3. Scroll back to top and load page 2 (final page) -> seq 1..60 prepended, button disappears, anchor preserved
              const page2Before = await page.evalJson<{ anchorBeforeTop: number }>(`(async () => {
                const card = document.querySelector('[data-session-id="acp-card-318"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 60));
                const anchorEl = card.querySelector('[data-block-id="seq-61"]');
                return {
                  anchorBeforeTop: anchorEl ? anchorEl.getBoundingClientRect().top : -9999,
                };
              })()`);

              const afterPage2 = await page.evalJson<{
                mountedCount: number;
                hiddenAfterPage2: string | null;
                stickyAfterPage2: string | null;
                scrollTopAfterPage2: number;
                nearBottomAfterPage2: boolean;
                anchorIdMatched: boolean;
                anchorDeltaPx: number;
                hasSeq1: boolean;
                remoteBtnExists: boolean;
                localFoldBtnExists: boolean;
                summary: {
                  loadCalls: number;
                  itemCount: number;
                  firstId: string | null;
                  hasMoreHistory: boolean;
                  oldestTimelineSeq: number | null;
                };
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="acp-card-318"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                card.querySelector('[data-testid="acp-load-earlier-history-btn"]').click();

                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  if (window.__getCardHistoryState().itemCount === 160) break;
                  await new Promise((r) => setTimeout(r, 25));
                }
                await new Promise((r) => setTimeout(r, 80));

                const anchorEl = card.querySelector('[data-block-id="seq-61"]');
                const anchorAfterTop = anchorEl ? anchorEl.getBoundingClientRect().top : -9999;
                const distFromBottom =
                  scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
                return {
                  mountedCount: card.querySelectorAll('.acp-timeline-item').length,
                  hiddenAfterPage2: scrollEl.getAttribute('data-hidden-count'),
                  stickyAfterPage2: scrollEl.getAttribute('data-sticky-bottom'),
                  scrollTopAfterPage2: scrollEl.scrollTop,
                  nearBottomAfterPage2: distFromBottom <= 40,
                  anchorIdMatched: Boolean(anchorEl),
                  anchorDeltaPx: Math.abs(anchorAfterTop - ${page2Before.anchorBeforeTop}),
                  hasSeq1: Boolean(card.querySelector('[data-block-id="seq-1"]')),
                  remoteBtnExists: Boolean(
                    card.querySelector('[data-testid="acp-load-earlier-history-btn"]'),
                  ),
                  localFoldBtnExists: Boolean(
                    card.querySelector('[data-testid="acp-load-earlier-btn"]'),
                  ),
                  summary: window.__getCardHistoryState(),
                };
              })()`);

              expect(afterPage2.summary.loadCalls).toBe(2);
              expect(afterPage2.summary.itemCount).toBe(160);
              expect(afterPage2.summary.firstId).toBe('seq-1');
              expect(afterPage2.summary.hasMoreHistory).toBe(false);
              expect(afterPage2.summary.oldestTimelineSeq).toBe(1);
              expect(afterPage2.mountedCount).toBe(160);
              expect(afterPage2.hiddenAfterPage2).toBe('0');
              expect(afterPage2.hasSeq1).toBe(true);
              expect(afterPage2.stickyAfterPage2).toBe('false');
              expect(afterPage2.nearBottomAfterPage2).toBe(false);
              expect(afterPage2.scrollTopAfterPage2).toBeGreaterThan(200);
              expect(afterPage2.anchorIdMatched).toBe(true);
              expect(afterPage2.anchorDeltaPx).toBeLessThanOrEqual(4);
              expect(afterPage2.remoteBtnExists).toBe(false);
              expect(afterPage2.localFoldBtnExists).toBe(false);

              await captureScreenshotIfEnabled(page, 'issue-318-card-paginated-anchored.png');

              // 4. Open Focus modal from card -> reuses shared acpRuntimeStore without refetching
              const focusSnap = await page.evalJson<{
                modalOpened: boolean;
                loadCalls: number;
                remoteBtnInFocus: boolean;
                hasSeq1InFocus: boolean;
                virtualized: string | null;
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="acp-card-318"]');
                card.querySelector('.acp-focus-btn').click();
                const deadline = Date.now() + 3000;
                let modal = null;
                while (Date.now() < deadline) {
                  modal = document.querySelector('.acp-focus-modal');
                  if (modal) break;
                  await new Promise((r) => setTimeout(r, 25));
                }
                const scrollEl = modal.querySelector('.acp-timeline-scroll');
                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 120));
                return {
                  modalOpened: Boolean(modal),
                  loadCalls: window.__getCardHistoryState().loadCalls,
                  remoteBtnInFocus: Boolean(
                    modal.querySelector('[data-testid="acp-load-earlier-history-btn"]'),
                  ),
                  hasSeq1InFocus: Boolean(modal.querySelector('[data-block-id="seq-1"]')),
                  virtualized: scrollEl.getAttribute('data-virtualized'),
                };
              })()`);

              expect(focusSnap.modalOpened).toBe(true);
              expect(focusSnap.loadCalls).toBe(2);
              expect(focusSnap.remoteBtnInFocus).toBe(false);
              expect(focusSnap.hasSeq1InFocus).toBe(true);
              expect(focusSnap.virtualized).toBe('true');

              await captureScreenshotIfEnabled(page, 'issue-318-focus-shared-history.png');
              expect(page.errors).toEqual([]);
            },
            { viewport: { width: 1280, height: 840, deviceScaleFactor: 1 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-318-card-history-harness',
              configureServer(server) {
                server.middlewares.use('/__acp-card-history-harness.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__acp-card-history-harness.html',
                    CARD_HISTORY_HARNESS_HTML,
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
