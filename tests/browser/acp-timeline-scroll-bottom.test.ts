import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const SCROLL_HARNESS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/src/shared/theme/tokens.css" />
    <link rel="stylesheet" href="/src/shared/theme/base.css" />
    <link rel="stylesheet" href="/src/features/canvas/components/modals.css" />
    <link rel="stylesheet" href="/src/features/agent/session/components/acp-session-card.css" />
    <link rel="stylesheet" href="/src/features/agent/timeline/components/acp-drawer-timeline.css" />
    <style>
      body {
        margin: 0;
        padding: 16px;
        background: var(--ph-canvas-bg);
        color: var(--ph-text-primary);
        font-family: var(--ph-font-sans);
      }
      .harness-grid {
        display: grid;
        grid-template-columns: 380px 520px 360px;
        gap: 16px;
        align-items: start;
      }
      .harness-panel {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--ph-border-strong);
        border-radius: 12px;
        overflow: hidden;
        background: var(--ph-surface);
      }
      .harness-panel.mode-card {
        width: 100%;
        height: 440px;
      }
      .harness-panel.mode-focus {
        width: 100%;
        height: 480px;
      }
      .harness-panel.mode-drawer {
        width: 100%;
        height: 440px;
      }
      .harness-header {
        padding: 8px 12px;
        font-size: 12px;
        font-weight: 600;
        border-bottom: 1px solid var(--ph-border);
        background: var(--ph-surface-elevated);
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React, { useCallback, useRef, useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { AcpTimelineView } from '/src/features/agent/timeline/components/AcpTimelineView.tsx';
      import { createInitialAcpRuntimeState } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import {
        appendUserPrompt,
        enqueuePrompt,
      } from '/src/features/agent/timeline/model/acp-timeline/queue.ts';
      import { reduceAcpEvent } from '/src/features/agent/timeline/model/acp-timeline/reducer.ts';
      import { I18nProvider } from '/src/shared/i18n/index.ts';

      function buildSeedRuntime(sessionId, turnCount) {
        let state = createInitialAcpRuntimeState();
        let ts = 1000;
        for (let i = 1; i <= turnCount; i += 1) {
          state = appendUserPrompt(
            state,
            'Turn #' + i + ': Inspect timeline layout and verify height stability across long history blocks.',
            ts++,
          );
          const tallBlock =
            i % 3 === 0
              ? '\\n\\n\`\`\`ts\\nconst block = ' +
                i +
                ';\\nfunction measure() {\\n  return block * 2;\\n}\\n// Extra padding line A\\n// Extra padding line B\\n// Extra padding line C\\n\`\`\`'
              : '\\n\\nParagraph line 2 for turn #' + i + ' ensuring realistic multi-line wrapping height.';
          state = reduceAcpEvent(state, {
            sessionId,
            kind: 'textChunk',
            text: 'Assistant response #' + i + ' with detailed analysis.' + tallBlock,
            ts: ts++,
          });
          state = reduceAcpEvent(state, {
            sessionId,
            kind: 'turnFinished',
            stopReason: 'end_turn',
            ts: ts++,
          });
        }
        return state;
      }

      function Harness() {
        // Card: 22 turns = 44 blocks (> 30 sliding window so every new message trims a tall top block)
        const [cardRuntime, setCardRuntime] = useState(() => buildSeedRuntime('card-210', 22));
        // Focus: 45 turns = 90 blocks (> 80 virtualized focus timeline)
        const [focusRuntime, setFocusRuntime] = useState(() => buildSeedRuntime('focus-210', 45));
        // Drawer: 18 turns = 36 blocks
        const [drawerRuntime, setDrawerRuntime] = useState(() => buildSeedRuntime('drawer-210', 18));
        const asyncDelayRef = useRef({ card: 45, focus: 45, drawer: 45 });

        window.__setSendDelay = (mode, delayMs) => {
          asyncDelayRef.current[mode] = delayMs;
        };

        const makeSender = (mode, setRuntime) =>
          useCallback(
            (sid, text, attachments) => {
              const delay = asyncDelayRef.current[mode] ?? 45;
              setRuntime((prev) => {
                if (prev.status === 'running') {
                  return enqueuePrompt(prev, text, null, attachments);
                }
                return prev;
              });
              setTimeout(() => {
                setRuntime((prev) => {
                  if (prev.status === 'running') return prev;
                  return appendUserPrompt(prev, text, Date.now(), { attachments });
                });
              }, delay);
            },
            [mode, setRuntime],
          );

        const onSendCard = makeSender('card', setCardRuntime);
        const onSendFocus = makeSender('focus', setFocusRuntime);
        const onSendDrawer = makeSender('drawer', setDrawerRuntime);

        window.__pushAssistantChunk = (mode, text) => {
          const setter =
            mode === 'card'
              ? setCardRuntime
              : mode === 'focus'
                ? setFocusRuntime
                : setDrawerRuntime;
          const sid = mode + '-210';
          setter((prev) =>
            reduceAcpEvent(prev, {
              sessionId: sid,
              kind: 'textChunk',
              text,
              ts: Date.now(),
            }),
          );
        };

        window.__finishTurn = (mode) => {
          const setter =
            mode === 'card'
              ? setCardRuntime
              : mode === 'focus'
                ? setFocusRuntime
                : setDrawerRuntime;
          const sid = mode + '-210';
          setter((prev) =>
            reduceAcpEvent(prev, {
              sessionId: sid,
              kind: 'turnFinished',
              stopReason: 'end_turn',
              ts: Date.now(),
            }),
          );
        };

        window.__setStatus = (mode, status) => {
          const setter =
            mode === 'card'
              ? setCardRuntime
              : mode === 'focus'
                ? setFocusRuntime
                : setDrawerRuntime;
          const sid = mode + '-210';
          setter((prev) =>
            reduceAcpEvent(prev, {
              sessionId: sid,
              kind: 'statusChanged',
              status,
              ts: Date.now(),
            }),
          );
        };

        window.__injectAsyncHeightGrowth = (mode, extraPx) => {
          const panel = document.querySelector('[data-harness-mode="' + mode + '"]');
          const items = panel.querySelectorAll('.acp-timeline-item');
          const last = items[items.length - 1];
          if (!last) return false;
          const spacer = document.createElement('div');
          spacer.className = 'async-image-growth-sim';
          spacer.style.height = extraPx + 'px';
          spacer.style.width = '100%';
          spacer.style.borderRadius = '6px';
          spacer.style.background = 'rgba(56, 189, 248, 0.14)';
          spacer.style.marginTop = '6px';
          spacer.textContent = 'Loaded attachment image (' + extraPx + 'px)';
          last.appendChild(spacer);
          return true;
        };

        return React.createElement(
          I18nProvider,
          { initialPreference: 'zh-CN' },
          React.createElement(
            'div',
            { className: 'harness-grid' },
            React.createElement(
              'section',
              { className: 'harness-panel mode-card', 'data-harness-mode': 'card' },
              React.createElement('div', { className: 'harness-header' }, 'Card Mode (44 blocks > 30 window)'),
              React.createElement(AcpTimelineView, {
                sessionId: 'card-210',
                engine: 'claude',
                cwd: '/tmp/pulse-hub',
                runtime: cardRuntime,
                mode: 'card',
                scrollTestId: 'scroll-card',
                onSendPrompt: onSendCard,
                onCancelTurn: () => {},
                onRespondPermission: () => {},
                onRemoveQueuedPrompt: () => {},
              }),
            ),
            React.createElement(
              'section',
              { className: 'harness-panel mode-focus acp-focus-modal', 'data-harness-mode': 'focus' },
              React.createElement('div', { className: 'harness-header' }, 'Focus Mode (90 blocks virtualized)'),
              React.createElement(AcpTimelineView, {
                sessionId: 'focus-210',
                engine: 'codex',
                cwd: '/tmp/pulse-hub',
                runtime: focusRuntime,
                mode: 'focus',
                scrollTestId: 'scroll-focus',
                onSendPrompt: onSendFocus,
                onCancelTurn: () => {},
                onRespondPermission: () => {},
                onRemoveQueuedPrompt: () => {},
              }),
            ),
            React.createElement(
              'section',
              { className: 'harness-panel mode-drawer acp-drawer', 'data-harness-mode': 'drawer' },
              React.createElement('div', { className: 'harness-header' }, 'Drawer Mode (36 blocks)'),
              React.createElement(AcpTimelineView, {
                sessionId: 'drawer-210',
                engine: 'agy',
                cwd: '/tmp/pulse-hub',
                runtime: drawerRuntime,
                mode: 'drawer',
                scrollTestId: 'scroll-drawer',
                scrollClassName: 'acp-messages',
                onSendPrompt: onSendDrawer,
                onCancelTurn: () => {},
                onRespondPermission: () => {},
                onRemoveQueuedPrompt: () => {},
              }),
            ),
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));
      window.__issue210Ready = true;
    </script>
  </body>
</html>`;

interface ScrollMetricsSnapshot {
  distanceFromBottom: number;
  stickyBottom: string | null;
  hasBottomBtn: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  textTail: string;
}

describe('L2/L3: ACP Timeline Scroll-to-Bottom Stability on Message Send (Issue #210)', () => {
  browserIt(
    'reliably pins timeline to exact bottom (<= 2px) across card (>30 window), focus (virtualized), and drawer modes on scrolled-up send, multiline submit, async arrival, async height growth, and queued send while preserving user scroll-up detachment',
    async () => {
      const captureScreenshots = process.env.CAPTURE_ISSUE_210_SCREENSHOTS === '1';
      const screenshotDir = path.join(process.cwd(), 'test-results');

      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(
            async (page) => {
              await page.navigate(`${baseUrl}/__issue210_scroll_harness.html`, {
                waitAfterLoadMs: 350,
              });

              await page.waitFor('window.__issue210Ready === true', 5_000, 25);

              // Helper injected into page for deterministic input/submit/metrics checks
              await page.evalJson(`(() => {
                const valueSetter = Object.getOwnPropertyDescriptor(
                  HTMLTextAreaElement.prototype,
                  'value',
                ).set;
                window.__typeAndSubmit = async (mode, text) => {
                  const panel = document.querySelector('[data-harness-mode="' + mode + '"]');
                  const textarea = panel.querySelector('.acp-composer-input');
                  valueSetter.call(textarea, text);
                  textarea.dispatchEvent(new Event('input', { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 40));
                  const heightBeforeSubmit = textarea.getBoundingClientRect().height;
                  const sendBtn = panel.querySelector('.acp-send-btn');
                  sendBtn.click();
                  return { heightBeforeSubmit };
                };
                window.__readMetrics = (mode) => {
                  const panel = document.querySelector('[data-harness-mode="' + mode + '"]');
                  const scrollEl = panel.querySelector('.acp-timeline-scroll');
                  const items = scrollEl.querySelectorAll('.acp-timeline-item');
                  const lastItem = items[items.length - 1];
                  return {
                    distanceFromBottom:
                      scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight,
                    stickyBottom: scrollEl.getAttribute('data-sticky-bottom'),
                    hasBottomBtn: Boolean(panel.querySelector('[data-testid="acp-scroll-bottom-btn"]')),
                    scrollTop: scrollEl.scrollTop,
                    scrollHeight: scrollEl.scrollHeight,
                    clientHeight: scrollEl.clientHeight,
                    textTail: lastItem?.textContent?.trim() ?? '',
                  };
                };
                window.__waitForTextAndSettle = async (mode, needle, timeoutMs = 3000) => {
                  const deadline = Date.now() + timeoutMs;
                  while (Date.now() < deadline) {
                    const m = window.__readMetrics(mode);
                    if (m.textTail.includes(needle) && m.distanceFromBottom <= 2) {
                      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                      return window.__readMetrics(mode);
                    }
                    await new Promise((r) => setTimeout(r, 25));
                  }
                  return window.__readMetrics(mode);
                };
                return true;
              })()`);

              // 1. CARD MODE (>30 window): scroll to TOP, send multi-line message (async userPrompt + top trim + streaming + async 180px image growth)
              const cardResult = await page.evalJson<{
                afterScrollUp: ScrollMetricsSnapshot;
                textareaHeightBeforeSubmit: number;
                afterAsyncUserPrompt: ScrollMetricsSnapshot;
                afterStreamReply: ScrollMetricsSnapshot;
                afterAsyncImageGrowth: ScrollMetricsSnapshot;
                afterQueuedSendFromMid: ScrollMetricsSnapshot;
                afterUserWheelUp: ScrollMetricsSnapshot;
                scrollTopAfterStreamWhileDetached: number;
                scrollTopBeforeStreamWhileDetached: number;
              }>(`(async () => {
                const panel = document.querySelector('[data-harness-mode="card"]');
                const scrollEl = panel.querySelector('.acp-timeline-scroll');

                // Scroll to top -> verify detached
                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const afterScrollUp = window.__readMetrics('card');

                // Type 5-line prompt -> textarea grows -> click Send -> textarea shrinks & async userPrompt arrives (trims top block of 30-item window)
                const multilineText = 'Line 1: Verify scroll bottom\\nLine 2: After multiline collapse\\nLine 3: With 30-block sliding window\\nLine 4: Async Tauri userPrompt\\nLine 5: CARD_MULTILINE_TOKEN';
                const { heightBeforeSubmit } = await window.__typeAndSubmit('card', multilineText);
                const afterAsyncUserPrompt = await window.__waitForTextAndSettle('card', 'CARD_MULTILINE_TOKEN');

                // Stream assistant reply chunks with tall code block
                window.__pushAssistantChunk('card', 'Streaming analysis:\\n\\n\`\`\`ts\\nconst a = 1;\\nconst b = 2;\\nconst c = 3;\\n\`\`\`\\nCARD_STREAM_DONE');
                const afterStreamReply = await window.__waitForTextAndSettle('card', 'CARD_STREAM_DONE');

                // Simulate async image attachment / secondary DOM height expansion (+180px) without changing blocks
                window.__injectAsyncHeightGrowth('card', 180);
                await new Promise((r) => setTimeout(r, 100));
                const afterAsyncImageGrowth = window.__readMetrics('card');

                // While still running, scroll to middle then send a queued prompt -> queue bar shrinks clientHeight, must stay at exact bottom
                scrollEl.scrollTop = Math.floor(scrollEl.scrollHeight * 0.4);
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                await window.__typeAndSubmit('card', 'Queued follow-up while running');
                await new Promise((r) => setTimeout(r, 120));
                const afterQueuedSendFromMid = window.__readMetrics('card');

                // Genuine user scroll up via wheel + scroll -> must detach & NOT hijack on further streaming
                scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
                scrollEl.scrollTop = 90;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const afterUserWheelUp = window.__readMetrics('card');
                const scrollTopBeforeStreamWhileDetached = scrollEl.scrollTop;

                for (let k = 1; k <= 5; k += 1) {
                  window.__pushAssistantChunk('card', '\\nDetached stream line ' + k);
                  await new Promise((r) => setTimeout(r, 15));
                }
                await new Promise((r) => setTimeout(r, 60));
                const scrollTopAfterStreamWhileDetached = scrollEl.scrollTop;

                // Restore card to bottom with a final clean send for optional visual capture
                window.__finishTurn('card');

                return {
                  afterScrollUp,
                  textareaHeightBeforeSubmit: heightBeforeSubmit,
                  afterAsyncUserPrompt,
                  afterStreamReply,
                  afterAsyncImageGrowth,
                  afterQueuedSendFromMid,
                  afterUserWheelUp,
                  scrollTopBeforeStreamWhileDetached,
                  scrollTopAfterStreamWhileDetached,
                };
              })()`);

              expect(cardResult.afterScrollUp.stickyBottom).toBe('false');
              expect(cardResult.afterScrollUp.hasBottomBtn).toBe(true);
              expect(cardResult.textareaHeightBeforeSubmit).toBeGreaterThan(60);

              expect(cardResult.afterAsyncUserPrompt.stickyBottom).toBe('true');
              expect(cardResult.afterAsyncUserPrompt.hasBottomBtn).toBe(false);
              expect(cardResult.afterAsyncUserPrompt.distanceFromBottom).toBeLessThanOrEqual(2);

              expect(cardResult.afterStreamReply.stickyBottom).toBe('true');
              expect(cardResult.afterStreamReply.hasBottomBtn).toBe(false);
              expect(cardResult.afterStreamReply.distanceFromBottom).toBeLessThanOrEqual(2);

              expect(cardResult.afterAsyncImageGrowth.stickyBottom).toBe('true');
              expect(cardResult.afterAsyncImageGrowth.hasBottomBtn).toBe(false);
              expect(cardResult.afterAsyncImageGrowth.distanceFromBottom).toBeLessThanOrEqual(2);

              expect(cardResult.afterQueuedSendFromMid.stickyBottom).toBe('true');
              expect(cardResult.afterQueuedSendFromMid.hasBottomBtn).toBe(false);
              expect(cardResult.afterQueuedSendFromMid.distanceFromBottom).toBeLessThanOrEqual(2);

              expect(cardResult.afterUserWheelUp.stickyBottom).toBe('false');
              expect(cardResult.afterUserWheelUp.hasBottomBtn).toBe(true);
              expect(cardResult.scrollTopAfterStreamWhileDetached).toBeCloseTo(
                cardResult.scrollTopBeforeStreamWhileDetached,
                0,
              );

              // 2. FOCUS MODE (virtualized >80 blocks): scroll to top -> send multiline -> async arrival -> async height growth -> user scroll-up detachment
              const focusResult = await page.evalJson<{
                virtualized: string | null;
                afterScrollUp: ScrollMetricsSnapshot;
                afterAsyncUserPrompt: ScrollMetricsSnapshot;
                afterAsyncGrowth: ScrollMetricsSnapshot;
                afterUserScrollUp: ScrollMetricsSnapshot;
              }>(`(async () => {
                const panel = document.querySelector('[data-harness-mode="focus"]');
                const scrollEl = panel.querySelector('.acp-timeline-scroll');
                const virtualized = scrollEl.getAttribute('data-virtualized');

                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 100));
                const afterScrollUp = window.__readMetrics('focus');

                await window.__typeAndSubmit(
                  'focus',
                  'Focus line 1\\nFocus line 2\\nFocus line 3\\nFOCUS_SUBMIT_TOKEN',
                );
                const afterAsyncUserPrompt = await window.__waitForTextAndSettle('focus', 'FOCUS_SUBMIT_TOKEN');

                window.__injectAsyncHeightGrowth('focus', 150);
                await new Promise((r) => setTimeout(r, 120));
                const afterAsyncGrowth = window.__readMetrics('focus');

                scrollEl.scrollTop = 100;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 100));
                const afterUserScrollUp = window.__readMetrics('focus');

                return {
                  virtualized,
                  afterScrollUp,
                  afterAsyncUserPrompt,
                  afterAsyncGrowth,
                  afterUserScrollUp,
                };
              })()`);

              expect(focusResult.virtualized).toBe('true');
              expect(focusResult.afterScrollUp.stickyBottom).toBe('false');
              expect(focusResult.afterScrollUp.hasBottomBtn).toBe(true);
              expect(focusResult.afterAsyncUserPrompt.stickyBottom).toBe('true');
              expect(focusResult.afterAsyncUserPrompt.hasBottomBtn).toBe(false);
              expect(focusResult.afterAsyncUserPrompt.distanceFromBottom).toBeLessThanOrEqual(2);
              expect(focusResult.afterAsyncGrowth.stickyBottom).toBe('true');
              expect(focusResult.afterAsyncGrowth.distanceFromBottom).toBeLessThanOrEqual(2);
              expect(focusResult.afterUserScrollUp.stickyBottom).toBe('false');
              expect(focusResult.afterUserScrollUp.hasBottomBtn).toBe(true);

              // 3. DRAWER MODE: scroll to middle -> send multiline -> async arrival -> async height growth -> user scroll-up detachment
              const drawerResult = await page.evalJson<{
                afterScrollUp: ScrollMetricsSnapshot;
                afterAsyncUserPrompt: ScrollMetricsSnapshot;
                afterAsyncGrowth: ScrollMetricsSnapshot;
                afterUserScrollUp: ScrollMetricsSnapshot;
              }>(`(async () => {
                const panel = document.querySelector('[data-harness-mode="drawer"]');
                const scrollEl = panel.querySelector('.acp-timeline-scroll');

                scrollEl.scrollTop = Math.floor(scrollEl.scrollHeight * 0.35);
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const afterScrollUp = window.__readMetrics('drawer');

                await window.__typeAndSubmit(
                  'drawer',
                  'Drawer line 1\\nDrawer line 2\\nDRAWER_SUBMIT_TOKEN',
                );
                const afterAsyncUserPrompt = await window.__waitForTextAndSettle('drawer', 'DRAWER_SUBMIT_TOKEN');

                window.__injectAsyncHeightGrowth('drawer', 140);
                await new Promise((r) => setTimeout(r, 100));
                const afterAsyncGrowth = window.__readMetrics('drawer');

                scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
                scrollEl.scrollTop = 60;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const afterUserScrollUp = window.__readMetrics('drawer');

                return {
                  afterScrollUp,
                  afterAsyncUserPrompt,
                  afterAsyncGrowth,
                  afterUserScrollUp,
                };
              })()`);

              expect(drawerResult.afterScrollUp.stickyBottom).toBe('false');
              expect(drawerResult.afterScrollUp.hasBottomBtn).toBe(true);
              expect(drawerResult.afterAsyncUserPrompt.stickyBottom).toBe('true');
              expect(drawerResult.afterAsyncUserPrompt.hasBottomBtn).toBe(false);
              expect(drawerResult.afterAsyncUserPrompt.distanceFromBottom).toBeLessThanOrEqual(2);
              expect(drawerResult.afterAsyncGrowth.stickyBottom).toBe('true');
              expect(drawerResult.afterAsyncGrowth.distanceFromBottom).toBeLessThanOrEqual(2);
              expect(drawerResult.afterUserScrollUp.stickyBottom).toBe('false');
              expect(drawerResult.afterUserScrollUp.hasBottomBtn).toBe(true);

              if (captureScreenshots) {
                fs.mkdirSync(screenshotDir, { recursive: true });
                // Send one clean prompt on card + focus + drawer so screenshot shows all 3 pinned cleanly at bottom
                await page.evalJson(`(async () => {
                  await window.__typeAndSubmit('card', 'Card final verification: pinned cleanly at bottom');
                  await window.__waitForTextAndSettle('card', 'pinned cleanly at bottom');
                  window.__finishTurn('focus');
                  await window.__typeAndSubmit('focus', 'Focus final verification: virtualized bottom exact');
                  await window.__waitForTextAndSettle('focus', 'virtualized bottom exact');
                  window.__finishTurn('drawer');
                  await window.__typeAndSubmit('drawer', 'Drawer final verification: pinned cleanly at bottom');
                  await window.__waitForTextAndSettle('drawer', 'pinned cleanly at bottom');
                  return true;
                })()`);
                const shot1 = (await page.cdp.send('Page.captureScreenshot', {
                  format: 'png',
                })) as { data: string };
                fs.writeFileSync(
                  path.join(screenshotDir, 'issue-210-card-focus-drawer-pinned.png'),
                  Buffer.from(shot1.data, 'base64'),
                );
              }

              // 4. Full Pulse Hub canvas app smoke: create real ACP card, seed >30 blocks, scroll up, send multiline prompt -> verify exact bottom
              await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
              const appCardSnap = await page.evalJson<{
                beforeSend: ScrollMetricsSnapshot;
                afterSend: ScrollMetricsSnapshot;
                afterUserScrollUp: ScrollMetricsSnapshot;
              }>(`(async () => {
                const waitFor = async (fn, ms = 5000) => {
                  const end = Date.now() + ms;
                  while (Date.now() < end) {
                    const v = fn();
                    if (v) return v;
                    await new Promise((r) => setTimeout(r, 35));
                  }
                  throw new Error('Timed out waiting for element');
                };

                const addBtn = await waitFor(() =>
                  document.querySelector('[data-testid="dock-add-card-btn"], .canvas-add-card-btn'),
                );
                addBtn.click();
                const cwdInput = await waitFor(() =>
                  document.querySelector('[data-testid="acp-cwd-input"]'),
                );
                const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                inputSetter.call(cwdInput, '/tmp/projects/issue-210-scroll');
                cwdInput.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('.add-card-acp-section button[type="submit"]').click();

                const card = await waitFor(() => document.querySelector('.acp-session-card'));
                const sid = card.getAttribute('data-session-id');

                const events = [];
                for (let i = 1; i <= 20; i += 1) {
                  events.push(
                    { sessionId: sid, kind: 'userPrompt', text: 'History question #' + i, ts: 1000 + i * 10 },
                    {
                      sessionId: sid,
                      kind: 'textChunk',
                      text:
                        'History answer #' +
                        i +
                        '\\n\\n\`\`\`ts\\nexport const step' +
                        i +
                        ' = ' +
                        i +
                        ';\\n\`\`\`',
                      ts: 1001 + i * 10,
                    },
                    { sessionId: sid, kind: 'turnFinished', stopReason: 'end_turn', ts: 1002 + i * 10 },
                  );
                }
                window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', { detail: events }));

                const scrollEl = await waitFor(() => {
                  const el = card.querySelector('.acp-timeline-scroll');
                  return el && el.querySelectorAll('.acp-timeline-item').length === 30 ? el : null;
                });
                await new Promise((r) => setTimeout(r, 80));

                const readCard = () => {
                  const items = scrollEl.querySelectorAll('.acp-timeline-item');
                  return {
                    distanceFromBottom:
                      scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight,
                    stickyBottom: scrollEl.getAttribute('data-sticky-bottom'),
                    hasBottomBtn: Boolean(card.querySelector('[data-testid="acp-scroll-bottom-btn"]')),
                    scrollTop: scrollEl.scrollTop,
                    scrollHeight: scrollEl.scrollHeight,
                    clientHeight: scrollEl.clientHeight,
                    textTail: items[items.length - 1]?.textContent?.trim() ?? '',
                  };
                };

                // Scroll to top -> verify detached
                scrollEl.scrollTop = 0;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const beforeSend = readCard();

                // Type multiline prompt & submit
                const textarea = card.querySelector('.acp-composer-input');
                const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                taSetter.call(
                  textarea,
                  'Multiline line 1\\nMultiline line 2\\nMultiline line 3\\nAPP_SEND_BOTTOM_OK',
                );
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 40));
                card.querySelector('.acp-send-btn').click();

                const deadline = Date.now() + 3000;
                while (Date.now() < deadline) {
                  const snap = readCard();
                  if (
                    scrollEl.textContent?.includes('APP_SEND_BOTTOM_OK') &&
                    snap.distanceFromBottom <= 2 &&
                    snap.stickyBottom === 'true'
                  ) {
                    await new Promise((r) => setTimeout(r, 120));
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 30));
                }
                const afterSend = readCard();

                // Also verify user scroll up still detaches cleanly in full app
                scrollEl.scrollTop = 40;
                scrollEl.dispatchEvent(new Event('scroll'));
                await new Promise((r) => setTimeout(r, 80));
                const afterUserScrollUp = readCard();

                return { beforeSend, afterSend, afterUserScrollUp };
              })()`);

              expect(appCardSnap.beforeSend.stickyBottom).toBe('false');
              expect(appCardSnap.beforeSend.hasBottomBtn).toBe(true);
              expect(appCardSnap.afterSend.stickyBottom).toBe('true');
              expect(appCardSnap.afterSend.hasBottomBtn).toBe(false);
              expect(appCardSnap.afterSend.distanceFromBottom).toBeLessThanOrEqual(2);
              expect(appCardSnap.afterUserScrollUp.stickyBottom).toBe('false');
              expect(appCardSnap.afterUserScrollUp.hasBottomBtn).toBe(true);

              if (captureScreenshots) {
                fs.mkdirSync(screenshotDir, { recursive: true });
                // Screenshot A: Detached user scroll-up showing "↓ 回到底部" button
                const shotDetached = (await page.cdp.send('Page.captureScreenshot', {
                  format: 'png',
                })) as { data: string };
                fs.writeFileSync(
                  path.join(screenshotDir, 'issue-210-canvas-card-scrolled-up.png'),
                  Buffer.from(shotDetached.data, 'base64'),
                );

                // Send one more multiline message -> jump cleanly to bottom and capture Screenshot B
                await page.evalJson(`(async () => {
                  const card = document.querySelector('.acp-session-card');
                  const scrollEl = card.querySelector('.acp-timeline-scroll');
                  const textarea = card.querySelector('.acp-composer-input');
                  const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                  taSetter.call(
                    textarea,
                    '已向上回看历史，现在发送多行消息验证\\n自动精确贴底定位（distance <= 2px）',
                  );
                  textarea.dispatchEvent(new Event('input', { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 40));
                  card.querySelector('.acp-send-btn').click();
                  await new Promise((r) => setTimeout(r, 350));
                  return {
                    dist: scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight,
                    sticky: scrollEl.getAttribute('data-sticky-bottom'),
                  };
                })()`);
                const shotPinned = (await page.cdp.send('Page.captureScreenshot', {
                  format: 'png',
                })) as { data: string };
                fs.writeFileSync(
                  path.join(screenshotDir, 'issue-210-canvas-card-after-send-bottom.png'),
                  Buffer.from(shotPinned.data, 'base64'),
                );
              }

              expect(page.errors).toEqual([]);
            },
            { viewport: { width: 1360, height: 860, deviceScaleFactor: 1 } },
          );
        },
        {
          plugins: [
            {
              name: 'issue-210-scroll-harness',
              configureServer(server) {
                server.middlewares.use('/__issue210_scroll_harness.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__issue210_scroll_harness.html',
                    SCROLL_HARNESS_HTML,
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
    60_000,
  );
});
