import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const FOCUS_HISTORY_HARNESS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/src/styles/tokens.css" />
    <link rel="stylesheet" href="/src/styles/base.css" />
    <link rel="stylesheet" href="/src/styles/modals.css" />
    <link rel="stylesheet" href="/src/styles/acp-session-card.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React, { useCallback, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import {
        createInitialAcpRuntimeState,
        prependEarlierTimelinePage,
      } from '/src/canvas-runtime/acpSessionTimeline.ts';
      import { AcpFocusModal } from '/src/components/AcpFocusModal.tsx';
      import { I18nProvider } from '/src/i18n/index.ts';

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
