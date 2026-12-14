import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PROFILER_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="profiler-root"></div>
    <script type="module">
      import React, { Profiler, useCallback, useMemo, useRef, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import {
        AcpTimelineBlock,
        AcpTimelineHistoryList,
      } from '/src/features/agent/timeline/components/AcpTimelineBlock.tsx';
      import { groupTimelineItems } from '/src/features/agent/timeline/model/acp-timeline/grouping.ts';
      import { createInitialAcpRuntimeState } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { appendUserPrompt } from '/src/features/agent/timeline/model/acp-timeline/queue.ts';
      import { reduceAcpEvent } from '/src/features/agent/timeline/model/acp-timeline/reducer.ts';
      import {
        partitionTimelineBlocks,
        stabilizeDisplayBlocks,
      } from '/src/features/agent/timeline/model/acpTimelineWindow.ts';
      import { I18nProvider, getDictionary } from '/src/shared/i18n/index.ts';

      let initial = createInitialAcpRuntimeState();
      let ts = 1000;
      for (let i = 1; i <= 10; i += 1) {
        initial = appendUserPrompt(initial, 'Turn ' + i, ts++);
        initial = reduceAcpEvent(initial, {
          sessionId: 'prof-s1',
          kind: 'thoughtChunk',
          text: 'Thought ' + i,
          ts: ts++,
        });
        initial = reduceAcpEvent(initial, {
          sessionId: 'prof-s1',
          kind: 'toolCall',
          toolCallId: 'tc-' + i,
          title: 'Tool ' + i,
          status: 'completed',
          ts: ts++,
        });
        initial = reduceAcpEvent(initial, {
          sessionId: 'prof-s1',
          kind: 'textChunk',
          text: 'Reply ' + i,
          ts: ts++,
        });
        initial = reduceAcpEvent(initial, {
          sessionId: 'prof-s1',
          kind: 'turnFinished',
          stopReason: 'end_turn',
          ts: ts++,
        });
      }
      initial = appendUserPrompt(initial, 'Active Turn', ts++);
      initial = reduceAcpEvent(initial, {
        sessionId: 'prof-s1',
        kind: 'textChunk',
        text: 'Token0',
        ts: ts++,
      });

      window.__profilerCounts = {
        historyHasCalls: 0,
        historyLabelReads: 0,
        activeCommits: 0,
      };

      const rawLabels = getDictionary('en-US').acpSession;
      const trackedLabels = new Proxy(rawLabels, {
        get(target, prop, receiver) {
          if (prop === 'processExpandTitle' || prop === 'processCollapseTitle') {
            window.__profilerCounts.historyLabelReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      function Harness() {
        const [runtime, setRuntime] = useState(initial);
        const [expandedIds, setExpandedIds] = useState(() => new Set());
        const prevBlocksRef = useRef([]);
        const prevSettledRef = useRef([]);
        const activeLabels = useMemo(() => getDictionary('en-US').acpSession, []);

        const trackedExpandedIds = useMemo(() => ({
          size: expandedIds.size,
          has(id) {
            window.__profilerCounts.historyHasCalls += 1;
            return expandedIds.has(id);
          },
          [Symbol.iterator]() {
            return expandedIds[Symbol.iterator]();
          },
          forEach(cb, thisArg) {
            expandedIds.forEach(cb, thisArg);
          },
          entries() {
            return expandedIds.entries();
          },
          keys() {
            return expandedIds.keys();
          },
          values() {
            return expandedIds.values();
          },
        }), [expandedIds]);

        window.__pushStreamToken = (token) => {
          setRuntime((prev) =>
            reduceAcpEvent(prev, {
              sessionId: 'prof-s1',
              kind: 'textChunk',
              text: token,
              ts: Date.now(),
            }),
          );
        };

        const blocks = useMemo(() => {
          const grouped = groupTimelineItems(runtime.items, 'en-US');
          const stabilized = stabilizeDisplayBlocks(prevBlocksRef.current, grouped);
          prevBlocksRef.current = stabilized;
          return stabilized;
        }, [runtime.items]);

        const { settledBlocks, activeBlock } = useMemo(() => {
          const next = partitionTimelineBlocks(blocks, prevSettledRef.current);
          prevSettledRef.current = next.settledBlocks;
          return next;
        }, [blocks]);

        const onToggleGroup = useCallback((blockId) => {
          setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(blockId)) next.delete(blockId);
            else next.add(blockId);
            return next;
          });
        }, []);

        const onRespondPermission = useCallback(() => {}, []);

        return React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(
            'div',
            null,
            React.createElement(AcpTimelineHistoryList, {
              blocks: settledBlocks,
              sessionId: 'prof-s1',
              mode: 'card',
              expandedIds: trackedExpandedIds,
              labels: trackedLabels,
              onToggleGroup,
              onRespondPermission,
            }),
            activeBlock
              ? React.createElement(
                  Profiler,
                  {
                    id: 'active-tail',
                    onRender: () => {
                      window.__profilerCounts.activeCommits += 1;
                    },
                  },
                  React.createElement(AcpTimelineBlock, {
                    key: activeBlock.id,
                    block: activeBlock,
                    sessionId: 'prof-s1',
                    mode: 'card',
                    expanded: expandedIds.has(activeBlock.id),
                    isActiveStreaming: true,
                    labels: activeLabels,
                    onToggleGroup,
                    onRespondPermission,
                  }),
                )
              : null,
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('profiler-root')).render(
        React.createElement(Harness),
      );
    </script>
  </body>
</html>`;

describe('L2/L3: ACP Long-Conversation Timeline Perf, Sticky Scroll, Memo Isolation & Focus Virtualization (Issue #97)', () => {
  browserIt(
    'windows card timeline to 30 blocks, preserves scroll on load-earlier, locks scroll-up with jump-to-bottom, virtualizes focus modal (>80), and isolates React.memo history renders',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

              // 1. Create an ACP session card via language-agnostic selectors and push 45 turns (135 display blocks)
              const setupSnap = await page.evalJson<{
                sessionId: string;
                mountedCount: number;
                hiddenCount: string | null;
                batchCount: string | null;
                loadEarlierText: string;
                stickyBottom: string | null;
                hasBottomBtn: boolean;
                nearBottom: boolean;
              }>(`(async () => {
                const waitFor = async (fn, ms = 5000) => {
                  const end = Date.now() + ms;
                  while (Date.now() < end) {
                    const v = fn();
                    if (v) return v;
                    await new Promise((r) => setTimeout(r, 40));
                  }
                  throw new Error('Timed out waiting for selector');
                };

                const addBtn = await waitFor(() =>
                  document.querySelector('[data-testid="dock-add-card-btn"], .canvas-add-card-btn'),
                );
                addBtn.click();

                const cwdInput = await waitFor(() =>
                  document.querySelector('[data-testid="acp-cwd-input"]'),
                );
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(cwdInput, '/tmp/projects/long-session');
                cwdInput.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('.add-card-acp-section button[type="submit"]').click();

                const card = await waitFor(() => document.querySelector('.acp-session-card'));
                const sid = card.getAttribute('data-session-id');

                const events = [{ sessionId: sid, kind: 'statusChanged', status: 'running' }];
                for (let i = 1; i <= 45; i += 1) {
                  events.push(
                    { sessionId: sid, kind: 'userPrompt', text: 'Turn ' + i, ts: 999 + i * 10 },
                    { sessionId: sid, kind: 'thoughtChunk', text: 'Inspecting step ' + i, ts: 1000 + i * 10 },
                    { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-' + i, title: 'Read file_' + i + '.ts', status: 'completed', toolKind: 'read', ts: 1001 + i * 10 },
                    { sessionId: sid, kind: 'textChunk', text: 'Completed analysis block #' + i + ' with verification details.', ts: 1002 + i * 10 },
                  );
                }
                window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', { detail: events }));

                const scrollEl = await waitFor(() => {
                  const el = card.querySelector('.acp-timeline-scroll');
                  return el && el.querySelectorAll('.acp-timeline-item').length === 30 ? el : null;
                });
                await new Promise((r) => setTimeout(r, 80));

                const loadBtn = card.querySelector('[data-testid="acp-load-earlier-btn"]');
                return {
                  sessionId: sid,
                  mountedCount: scrollEl.querySelectorAll('.acp-timeline-item').length,
                  hiddenCount: loadBtn?.getAttribute('data-hidden-count') ?? null,
                  batchCount: loadBtn?.getAttribute('data-batch-count') ?? null,
                  loadEarlierText: loadBtn?.textContent?.trim() ?? '',
                  stickyBottom: scrollEl.getAttribute('data-sticky-bottom'),
                  hasBottomBtn: Boolean(card.querySelector('[data-testid="acp-scroll-bottom-btn"]')),
                  nearBottom: scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 40,
                };
              })()`);

              expect(setupSnap.mountedCount).toBe(30);
              expect(setupSnap.hiddenCount).toBe('105');
              expect(setupSnap.batchCount).toBe('30');
              expect(setupSnap.loadEarlierText).toMatch(/加载更早 30 条|Load 30 earlier/);
              expect(setupSnap.stickyBottom).toBe('true');
              expect(setupSnap.hasBottomBtn).toBe(false);
              expect(setupSnap.nearBottom).toBe(true);

              // 2. Scroll up -> verify auto-scroll stops, "Back to bottom" appears, and 15 streaming chunks cause 0 history DOM mutations
              const scrollUpSnap = await page.evalJson<{
                scrollTopAfterLock: number;
                stickyAfterScrollUp: string | null;
                bottomBtnVisible: boolean;
                bottomBtnText: string;
                historyMutations: number;
                activeText: string;
                scrollTopAfterStream: number;
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(setupSnap.sessionId)} + '"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                scrollEl.scrollTop = 120;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));

                const bottomBtn = card.querySelector('[data-testid="acp-scroll-bottom-btn"]');
                const stickyBeforeStream = scrollEl.getAttribute('data-sticky-bottom');

                const historyEl = card.querySelector('.acp-timeline-history-list');
                let historyMutations = 0;
                const observer = new MutationObserver((records) => {
                  historyMutations += records.length;
                });
                observer.observe(historyEl, {
                  childList: true,
                  subtree: true,
                  characterData: true,
                  attributes: true,
                });

                for (let t = 1; t <= 15; t += 1) {
                  window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                    detail: {
                      sessionId: ${JSON.stringify(setupSnap.sessionId)},
                      kind: 'textChunk',
                      text: ' [tok-' + t + ']',
                      ts: 5000 + t,
                    },
                  }));
                  await new Promise((r) => setTimeout(r, 10));
                }
                await new Promise((r) => setTimeout(r, 60));
                observer.disconnect();

                const activeEl = card.querySelector('[data-acp-streaming="true"]');
                return {
                  scrollTopAfterLock: 120,
                  stickyAfterScrollUp: stickyBeforeStream,
                  bottomBtnVisible: Boolean(bottomBtn),
                  bottomBtnText: bottomBtn?.textContent?.trim() ?? '',
                  historyMutations,
                  activeText: activeEl?.textContent ?? '',
                  scrollTopAfterStream: scrollEl.scrollTop,
                };
              })()`);

              expect(scrollUpSnap.stickyAfterScrollUp).toBe('false');
              expect(scrollUpSnap.bottomBtnVisible).toBe(true);
              expect(scrollUpSnap.bottomBtnText).toMatch(/↓ 回到底部|↓ Back to bottom/);
              expect(scrollUpSnap.historyMutations).toBe(0);
              expect(scrollUpSnap.activeText).toContain('[tok-15]');
              expect(scrollUpSnap.scrollTopAfterStream).toBeCloseTo(120, 0);

              // 3. Click "Back to bottom" -> jumps to bottom, resumes auto-follow on subsequent tokens
              const resumeSnap = await page.evalJson<{
                nearBottomAfterClick: boolean;
                stickyAfterClick: string | null;
                bottomBtnAfterClick: boolean;
                nearBottomAfterMoreTokens: boolean;
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(setupSnap.sessionId)} + '"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                card.querySelector('[data-testid="acp-scroll-bottom-btn"]').click();

                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  const dist = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
                  if (dist <= 40 && scrollEl.getAttribute('data-sticky-bottom') === 'true') {
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 30));
                }

                const nearBottomAfterClick =
                  scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 40;
                const stickyAfterClick = scrollEl.getAttribute('data-sticky-bottom');
                const bottomBtnAfterClick = Boolean(
                  card.querySelector('[data-testid="acp-scroll-bottom-btn"]'),
                );

                for (let k = 1; k <= 3; k += 1) {
                  window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                    detail: {
                      sessionId: ${JSON.stringify(setupSnap.sessionId)},
                      kind: 'textChunk',
                      text: '\\nFollow-up line ' + k,
                      ts: 6000 + k,
                    },
                  }));
                }
                const followDeadline = Date.now() + 2000;
                while (Date.now() < followDeadline) {
                  const dist = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
                  if (dist <= 40 && scrollEl.textContent?.includes('Follow-up line 3')) {
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 30));
                }
                const nearBottomAfterMoreTokens =
                  scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 40;

                return {
                  nearBottomAfterClick,
                  stickyAfterClick,
                  bottomBtnAfterClick,
                  nearBottomAfterMoreTokens,
                };
              })()`);

              expect(resumeSnap.nearBottomAfterClick).toBe(true);
              expect(resumeSnap.stickyAfterClick).toBe('true');
              expect(resumeSnap.bottomBtnAfterClick).toBe(false);
              expect(resumeSnap.nearBottomAfterMoreTokens).toBe(true);

              // 4. Scroll to top, click "Load earlier 30", verify 60 blocks mounted and anchor block position stays stable
              const loadEarlierSnap = await page.evalJson<{
                mountedAfter: number;
                hiddenAfter: string | null;
                anchorIdMatched: boolean;
                anchorDeltaPx: number;
                scrollTopAfter: number;
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(setupSnap.sessionId)} + '"]');
                const scrollEl = card.querySelector('.acp-timeline-scroll');
                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 60));

                const firstAnchor = scrollEl.querySelector('.acp-timeline-item');
                const anchorId = firstAnchor.getAttribute('data-block-id');
                const beforeTop = firstAnchor.getBoundingClientRect().top;

                card.querySelector('[data-testid="acp-load-earlier-btn"]').click();
                await new Promise((r) => setTimeout(r, 80));

                const afterAnchor = scrollEl.querySelector('[data-block-id="' + anchorId + '"]');
                const afterTop = afterAnchor ? afterAnchor.getBoundingClientRect().top : -9999;
                const loadBtnAfter = card.querySelector('[data-testid="acp-load-earlier-btn"]');

                return {
                  mountedAfter: scrollEl.querySelectorAll('.acp-timeline-item').length,
                  hiddenAfter: loadBtnAfter?.getAttribute('data-hidden-count') ?? null,
                  anchorIdMatched: Boolean(afterAnchor),
                  anchorDeltaPx: Math.abs(afterTop - beforeTop),
                  scrollTopAfter: scrollEl.scrollTop,
                };
              })()`);

              expect(loadEarlierSnap.mountedAfter).toBe(60);
              expect(loadEarlierSnap.hiddenAfter).toBe('75');
              expect(loadEarlierSnap.anchorIdMatched).toBe(true);
              expect(loadEarlierSnap.anchorDeltaPx).toBeLessThanOrEqual(3);
              expect(loadEarlierSnap.scrollTopAfter).toBeGreaterThan(100);

              // 5. Open Focus Modal -> verify virtualization (>80 blocks), low DOM count, scroll to top & dynamic expand, jump back to bottom
              const focusSnap = await page.evalJson<{
                virtualized: string | null;
                initialMounted: number;
                initialNearBottom: boolean;
                topMounted: number;
                hasFirstIndex: boolean;
                topBottomBtnVisible: boolean;
                expandedStepCount: number;
                backBottomNearBottom: boolean;
                hasLastIndex: boolean;
              }>(`(async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(setupSnap.sessionId)} + '"]');
                card.querySelector('.acp-focus-btn').click();
                await new Promise((r) => setTimeout(r, 120));

                const modal = document.querySelector('.acp-focus-modal');
                const scrollEl = modal.querySelector('.acp-timeline-scroll');
                const virtualized = scrollEl.getAttribute('data-virtualized');
                const initialMounted = scrollEl.querySelectorAll('.acp-timeline-item').length;
                const initialNearBottom =
                  scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 40;

                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 120));

                const topMounted = scrollEl.querySelectorAll('.acp-timeline-item').length;
                const hasFirstIndex = Boolean(scrollEl.querySelector('[data-block-index="0"]'));
                const topBottomBtn = modal.querySelector('[data-testid="acp-scroll-bottom-btn"]');

                const firstProcessBtn = scrollEl.querySelector('.acp-process-group .acp-collapse-trigger');
                firstProcessBtn.click();
                await new Promise((r) => setTimeout(r, 80));
                const expandedStepCount = scrollEl.querySelectorAll('.acp-tool-step-row').length;

                topBottomBtn.click();
                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  const dist = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
                  if (dist <= 40 && scrollEl.querySelector('[data-block-index="134"]')) {
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 30));
                }

                return {
                  virtualized,
                  initialMounted,
                  initialNearBottom,
                  topMounted,
                  hasFirstIndex,
                  topBottomBtnVisible: Boolean(topBottomBtn),
                  expandedStepCount,
                  backBottomNearBottom:
                    scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 40,
                  hasLastIndex: Boolean(scrollEl.querySelector('[data-block-index="134"]')),
                };
              })()`);

              expect(focusSnap.virtualized).toBe('true');
              expect(focusSnap.initialMounted).toBeGreaterThan(0);
              expect(focusSnap.initialMounted).toBeLessThan(45);
              expect(focusSnap.initialNearBottom).toBe(true);
              expect(focusSnap.topMounted).toBeGreaterThan(0);
              expect(focusSnap.topMounted).toBeLessThan(45);
              expect(focusSnap.hasFirstIndex).toBe(true);
              expect(focusSnap.topBottomBtnVisible).toBe(true);
              expect(focusSnap.expandedStepCount).toBe(1);
              expect(focusSnap.backBottomNearBottom).toBe(true);
              expect(focusSnap.hasLastIndex).toBe(true);
              expect(page.errors).toEqual([]);

              // 6. Real React.memo render isolation check across 20 streaming tokens and single group toggle
              await page.navigate(`${baseUrl}/__issue97_memo_profiler.html`, { waitAfterLoadMs: 300 });
              const profilerSnap = await page.evalJson<{
                initialHasCalls: number;
                initialLabelReads: number;
                afterStreamHasCalls: number;
                afterStreamLabelReads: number;
                activeCommits: number;
                activeText: string;
                afterToggleLabelReads: number;
              }>(`(async () => {
                const initialHasCalls = window.__profilerCounts.historyHasCalls;
                const initialLabelReads = window.__profilerCounts.historyLabelReads;
                for (let i = 1; i <= 20; i += 1) {
                  window.__pushStreamToken(' +' + i);
                  await new Promise((r) => setTimeout(r, 12));
                }
                await new Promise((r) => setTimeout(r, 50));
                const afterStreamHasCalls = window.__profilerCounts.historyHasCalls;
                const afterStreamLabelReads = window.__profilerCounts.historyLabelReads;
                const activeCommits = window.__profilerCounts.activeCommits;
                const activeText = document.querySelector('[data-acp-streaming="true"]')?.textContent ?? '';

                document.querySelector('.acp-process-group .acp-collapse-trigger').click();
                await new Promise((r) => setTimeout(r, 50));
                const afterToggleLabelReads = window.__profilerCounts.historyLabelReads;

                return {
                  initialHasCalls,
                  initialLabelReads,
                  afterStreamHasCalls,
                  afterStreamLabelReads,
                  activeCommits,
                  activeText,
                  afterToggleLabelReads,
                };
              })()`);

              expect(profilerSnap.initialHasCalls).toBe(31);
              expect(profilerSnap.afterStreamHasCalls).toBe(profilerSnap.initialHasCalls);
              expect(profilerSnap.afterStreamLabelReads).toBe(profilerSnap.initialLabelReads);
              expect(profilerSnap.activeCommits).toBe(21);
              expect(profilerSnap.activeText).toContain('+20');
              expect(profilerSnap.afterToggleLabelReads).toBe(profilerSnap.afterStreamLabelReads + 1);
              expect(page.errors).toEqual([]);
            },
            { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-97-memo-profiler-harness',
              configureServer(server) {
                server.middlewares.use('/__issue97_memo_profiler.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__issue97_memo_profiler.html',
                    PROFILER_HARNESS_HTML,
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
    60000,
  );
});
