import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('Issue #262: ACP Multi-Status Visuals, Unread State, Inline Rename & Protocol Title Sync Browser E2E', () => {
  browserIt(
    'renders distinct 5-status visual accents with 0 FPS hidden gating, clears unread done on interaction, persists inline rename, and syncs protocol title updates without overwriting manual names',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            // Seed 6 side-by-side ACP cards covering all visual states on a dedicated canvas
            await page.evalJson(`(() => {
              const now = Date.now();
              const cards = [
                {
                  sessionId: 'acp-vis-running',
                  canvasId: 'default',
                  title: 'Claude Code · api-gateway',
                  engine: 'claude',
                  cwd: '/tmp/workspace/api-gateway',
                  archived: false,
                  x: 40,
                  y: 80,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 1,
                  pinned: false,
                  status: 'running',
                  timeline: [
                    { id: 'u1', kind: 'user', text: 'Run latency profiling across gateway routes', ts: now - 5000 },
                    { id: 't1', kind: 'tool', toolCallId: 'tc-1', title: 'Benchmark /v2/orders', status: 'running', ts: now - 2000 }
                  ],
                  archivedAt: null,
                  createdAt: now - 10000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-vis-waiting',
                  canvasId: 'default',
                  title: 'Codex · infra-deploy',
                  engine: 'codex',
                  cwd: '/tmp/workspace/infra-deploy',
                  archived: false,
                  x: 424,
                  y: 80,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                  status: 'waiting',
                  timeline: [
                    { id: 'u2', kind: 'user', text: 'Apply production rollout manifest', ts: now - 4000 },
                    {
                      id: 'p1',
                      kind: 'permission',
                      requestId: 'req-vis-1',
                      title: 'Allow running terraform apply?',
                      options: [
                        { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
                        { optionId: 'reject', name: 'Deny', kind: 'reject' }
                      ],
                      ts: now - 1500
                    }
                  ],
                  archivedAt: null,
                  createdAt: now - 9000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-vis-unread',
                  canvasId: 'default',
                  title: 'AGY · design-system',
                  engine: 'agy',
                  cwd: '/tmp/workspace/design-system',
                  archived: false,
                  x: 808,
                  y: 80,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 3,
                  pinned: false,
                  status: 'running',
                  timeline: [
                    { id: 'u3', kind: 'user', text: 'Audit token contrast ratios', ts: now - 3000 }
                  ],
                  archivedAt: null,
                  createdAt: now - 8000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-vis-done-read',
                  canvasId: 'default',
                  title: 'OpenCode · docs-site',
                  engine: 'opencode',
                  cwd: '/tmp/workspace/docs-site',
                  archived: false,
                  x: 40,
                  y: 580,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 4,
                  pinned: false,
                  status: 'done',
                  timeline: [
                    { id: 'u4', kind: 'user', text: 'Update changelog', ts: now - 7000 },
                    { id: 'a4', kind: 'assistant', text: 'Changelog updated and verified.', ts: now - 6000 }
                  ],
                  archivedAt: null,
                  createdAt: now - 7000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-vis-error',
                  canvasId: 'default',
                  title: 'DSH · payment-worker',
                  engine: 'dsh',
                  cwd: '/tmp/workspace/payment-worker',
                  archived: false,
                  x: 424,
                  y: 580,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 5,
                  pinned: false,
                  status: 'error',
                  lastError: 'ACP agent closed stdout unexpectedly',
                  timeline: [
                    { id: 'u5', kind: 'user', text: 'Run integration suite', ts: now - 5000 },
                    { id: 'e5', kind: 'error', summary: 'Session disconnected', hint: 'Retry', detail: 'closed stdout', ts: now - 4000 }
                  ],
                  archivedAt: null,
                  createdAt: now - 6000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-vis-idle',
                  canvasId: 'default',
                  title: 'Claude Code · scratchpad',
                  engine: 'claude',
                  cwd: '/tmp/workspace/scratchpad',
                  archived: false,
                  x: 808,
                  y: 580,
                  w: 360,
                  h: 440,
                  visible: true,
                  zIndex: 6,
                  pinned: false,
                  status: 'idle',
                  timeline: [],
                  archivedAt: null,
                  createdAt: now - 5000,
                  updatedAt: now
                }
              ];
              window.localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(cards));
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Trigger background completion on `acp-vis-unread` so it enters `done` unread state
            await page.evalJson(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: 'acp-vis-unread', kind: 'textChunk', text: 'Contrast ratios verified across all 4 themes.' },
                  { sessionId: 'acp-vis-unread', kind: 'turnFinished', stopReason: 'end_turn' }
                ]
              }));
              return new Promise((r) => setTimeout(() => r(true), 120));
            })()`);

            // 2. Verify all 6 cards render 3px top status bar, preserve exact 472px outer height,
            // omit duplicate header .acp-cwd-pill, and display distinct visual treatments
            const snapshot = await page.evalJson<{
              cards: Record<
                string,
                {
                  status: string | null;
                  unread: string | null;
                  barHeight: number;
                  barBg: string;
                  barAnim: string;
                  barAfterAnim: string;
                  cardAnim: string;
                  cardAfterAnim: string;
                  headerBg: string;
                  pillText: string;
                  titleText: string;
                  hasDuplicateCwdPill: boolean;
                  outerHeight: number;
                }
              >;
              minimapTones: Record<string, string | null>;
            }>(`(() => {
              const ids = [
                'acp-vis-running',
                'acp-vis-waiting',
                'acp-vis-unread',
                'acp-vis-done-read',
                'acp-vis-error',
                'acp-vis-idle'
              ];
              const cards = {};
              for (const id of ids) {
                const el = document.querySelector('.acp-session-card[data-session-id="' + id + '"]');
                const bar = el?.querySelector('[data-testid="acp-status-bar"]');
                const header = el?.querySelector('.acp-card-header');
                const pill = el?.querySelector('[data-testid="acp-status-pill"]');
                const title = el?.querySelector('[data-testid="acp-card-title"]');
                cards[id] = {
                  status: el?.getAttribute('data-acp-status') ?? null,
                  unread: el?.getAttribute('data-acp-unread') ?? null,
                  barHeight: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
                  barBg: bar ? getComputedStyle(bar).backgroundColor : '',
                  barAnim: bar ? getComputedStyle(bar).animationName : '',
                  barAfterAnim: bar ? getComputedStyle(bar, '::after').animationName : '',
                  cardAnim: el ? getComputedStyle(el).animationName : '',
                  cardAfterAnim: el ? getComputedStyle(el, '::after').animationName : '',
                  headerBg: header ? getComputedStyle(header).backgroundColor : '',
                  pillText: pill?.textContent?.trim() ?? '',
                  titleText: title?.textContent?.trim() ?? '',
                  hasDuplicateCwdPill: Boolean(el?.querySelector('.acp-cwd-pill')),
                  outerHeight: el ? Math.round(el.getBoundingClientRect().height) : 0,
                };
              }
              const minimapTones = {};
              for (const node of document.querySelectorAll('[data-testid="canvas-minimap-card"]')) {
                const cid = node.getAttribute('data-card-id');
                if (cid && ids.includes(cid)) {
                  minimapTones[cid] = node.getAttribute('data-card-tone');
                }
              }
              return { cards, minimapTones };
            })()`);

            expect(snapshot.cards['acp-vis-running'].status).toBe('running');
            expect(snapshot.cards['acp-vis-running'].barHeight).toBe(3);
            expect(snapshot.cards['acp-vis-running'].barAnim).toBe('none');
            expect(snapshot.cards['acp-vis-running'].barAfterAnim).toBe('acp-running-shimmer');
            expect(snapshot.cards['acp-vis-running'].outerHeight).toBe(472);
            expect(snapshot.cards['acp-vis-running'].hasDuplicateCwdPill).toBe(false);

            expect(snapshot.cards['acp-vis-waiting'].status).toBe('waiting');
            expect(snapshot.cards['acp-vis-waiting'].barHeight).toBe(3);
            expect(snapshot.cards['acp-vis-waiting'].cardAnim).toBe('none');
            expect(snapshot.cards['acp-vis-waiting'].cardAfterAnim).toBe('acp-waiting-ring-pulse');
            expect(snapshot.cards['acp-vis-waiting'].pillText).toMatch(/待审批|Confirm/);

            expect(snapshot.cards['acp-vis-unread'].status).toBe('done');
            expect(snapshot.cards['acp-vis-unread'].unread).toBe('true');
            expect(snapshot.cards['acp-vis-unread'].pillText).toMatch(/新回复|New reply/);
            expect(snapshot.cards['acp-vis-unread'].cardAnim).toBe('none');

            expect(snapshot.cards['acp-vis-done-read'].status).toBe('done');
            expect(snapshot.cards['acp-vis-done-read'].unread).toBeNull();
            expect(snapshot.cards['acp-vis-done-read'].pillText).toMatch(/已完成|Done/);

            expect(snapshot.cards['acp-vis-error'].status).toBe('error');
            expect(snapshot.cards['acp-vis-error'].pillText).toMatch(/出错|Error/);

            expect(snapshot.cards['acp-vis-idle'].status).toBe('idle');
            expect(snapshot.cards['acp-vis-idle'].cardAnim).toBe('none');

            // Distinct ambient headers across active/waiting/unread/error/idle
            expect(snapshot.cards['acp-vis-running'].headerBg).not.toBe(
              snapshot.cards['acp-vis-idle'].headerBg,
            );
            expect(snapshot.cards['acp-vis-waiting'].headerBg).not.toBe(
              snapshot.cards['acp-vis-running'].headerBg,
            );
            expect(snapshot.cards['acp-vis-unread'].headerBg).not.toBe(
              snapshot.cards['acp-vis-done-read'].headerBg,
            );
            expect(snapshot.cards['acp-vis-error'].headerBg).not.toBe(
              snapshot.cards['acp-vis-idle'].headerBg,
            );

            // Minimap tones stay semantically aligned (unread done -> success, read done -> neutral)
            expect(snapshot.minimapTones['acp-vis-running']).toBe('accent');
            expect(snapshot.minimapTones['acp-vis-waiting']).toBe('warning');
            expect(snapshot.minimapTones['acp-vis-unread']).toBe('success');
            expect(snapshot.minimapTones['acp-vis-done-read']).toBe('neutral');
            expect(snapshot.minimapTones['acp-vis-error']).toBe('danger');
            expect(snapshot.minimapTones['acp-vis-idle']).toBe('neutral');

            // 3. Verify 0 FPS motion gating when window is hidden (data-window-hidden="true")
            const hiddenMotion = await page.evalJson<{
              runningBarAnim: string;
              runningBarAfterAnim: string;
              waitingCardAnim: string;
              waitingCardAfterAnim: string;
            }>(`(() => {
              document.documentElement.setAttribute('data-window-hidden', 'true');
              const runBar = document.querySelector('[data-session-id="acp-vis-running"] [data-testid="acp-status-bar"]');
              const waitCard = document.querySelector('[data-session-id="acp-vis-waiting"]');
              const res = {
                runningBarAnim: runBar ? getComputedStyle(runBar).animationName : '',
                runningBarAfterAnim: runBar ? getComputedStyle(runBar, '::after').animationName : '',
                waitingCardAnim: waitCard ? getComputedStyle(waitCard).animationName : '',
                waitingCardAfterAnim: waitCard ? getComputedStyle(waitCard, '::after').animationName : '',
              };
              document.documentElement.removeAttribute('data-window-hidden');
              return res;
            })()`);
            expect(hiddenMotion.runningBarAnim).toBe('none');
            expect(hiddenMotion.runningBarAfterAnim).toBe('none');
            expect(hiddenMotion.waitingCardAnim).toBe('none');
            expect(hiddenMotion.waitingCardAfterAnim).toBe('none');

            // 4. Click unread card -> clears unread state immediately & updates minimap to neutral
            const afterClickUnread = await page.evalJson<{
              unread: string | null;
              pillText: string;
              minimapTone: string | null;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="acp-vis-unread"]');
              card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  const pill = card.querySelector('[data-testid="acp-status-pill"]');
                  const mini = document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="acp-vis-unread"]');
                  resolve({
                    unread: card.getAttribute('data-acp-unread'),
                    pillText: pill?.textContent?.trim() ?? '',
                    minimapTone: mini?.getAttribute('data-card-tone') ?? null,
                  });
                }, 80);
              });
            })()`);
            expect(afterClickUnread.unread).toBeNull();
            expect(afterClickUnread.pillText).toMatch(/已完成|Done/);
            expect(afterClickUnread.minimapTone).toBe('neutral');

            // 5. Protocol title sync (`titleUpdated`) updates default-titled card immediately
            const protoTitleSync = await page.evalJson<{
              idleTitle: string;
            }>(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: {
                  sessionId: 'acp-vis-idle',
                  kind: 'titleUpdated',
                  title: '  Investigate\\nWebSocket   Reconnect  '
                }
              }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  const title = document.querySelector('[data-session-id="acp-vis-idle"] [data-testid="acp-card-title"]');
                  resolve({ idleTitle: title?.textContent?.trim() ?? '' });
                }, 80);
              });
            })()`);
            expect(protoTitleSync.idleTitle).toBe('Investigate WebSocket Reconnect');

            // 6. Inline rename on card header: Esc cancels without opening focus modal,
            // Enter commits and persists across reload, and subsequent protocol titleUpdated cannot overwrite it
            const renameResult = await page.evalJson<{
              afterEscTitle: string;
              focusOpenedDuringEdit: boolean;
              afterEnterTitle: string;
              afterBlockedProtoTitle: string;
            }>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const card = document.querySelector('[data-session-id="acp-vis-idle"]');
              const btn = card.querySelector('[data-testid="acp-rename-btn"]');
              btn.click();

              return new Promise((resolve) => {
                setTimeout(() => {
                  const input1 = card.querySelector('[data-testid="acp-title-input"]');
                  // Double-clicking input while editing must NOT open Focus Modal
                  input1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  const focusOpenedDuringEdit = Boolean(document.querySelector('.acp-focus-modal'));
                  setVal(input1, 'Temporary Discarded Title');
                  input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

                  setTimeout(() => {
                    const afterEscTitle = card.querySelector('[data-testid="acp-card-title"]')?.textContent?.trim() ?? '';
                    // Now rename and commit with Enter
                    card.querySelector('[data-testid="acp-rename-btn"]').click();
                    setTimeout(() => {
                      const input2 = card.querySelector('[data-testid="acp-title-input"]');
                      setVal(input2, 'Release Readiness Audit');
                      input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                      setTimeout(() => {
                        const afterEnterTitle = card.querySelector('[data-testid="acp-card-title"]')?.textContent?.trim() ?? '';
                        // Dispatch protocol titleUpdated -> must NOT overwrite manual rename
                        window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                          detail: {
                            sessionId: 'acp-vis-idle',
                            kind: 'titleUpdated',
                            title: 'Engine Attempted Overwrite'
                          }
                        }));
                        setTimeout(() => {
                          const afterBlockedProtoTitle = card.querySelector('[data-testid="acp-card-title"]')?.textContent?.trim() ?? '';
                          resolve({
                            afterEscTitle,
                            focusOpenedDuringEdit,
                            afterEnterTitle,
                            afterBlockedProtoTitle,
                          });
                        }, 80);
                      }, 80);
                    }, 60);
                  }, 60);
                }, 60);
              });
            })()`);

            expect(renameResult.focusOpenedDuringEdit).toBe(false);
            expect(renameResult.afterEscTitle).toBe('Investigate WebSocket Reconnect');
            expect(renameResult.afterEnterTitle).toBe('Release Readiness Audit');
            expect(renameResult.afterBlockedProtoTitle).toBe('Release Readiness Audit');

            // 7. Open Focus Modal and verify inline rename + Esc doesn't close modal + Enter saves
            const focusRename = await page.evalJson<{
              modalStillOpenAfterEsc: boolean;
              modalTitleAfterEnter: string;
            }>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const card = document.querySelector('[data-session-id="acp-vis-idle"]');
              card.querySelector('.acp-focus-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const modal = document.querySelector('.acp-focus-modal');
                  modal.querySelector('[data-testid="acp-rename-btn"]').click();
                  setTimeout(() => {
                    const input1 = modal.querySelector('[data-testid="acp-title-input"]');
                    setVal(input1, 'Should Cancel');
                    input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                    setTimeout(() => {
                      const modalStillOpenAfterEsc = Boolean(document.querySelector('.acp-focus-modal'));
                      modal.querySelector('[data-testid="acp-rename-btn"]').click();
                      setTimeout(() => {
                        const input2 = modal.querySelector('[data-testid="acp-title-input"]');
                        setVal(input2, 'Release Readiness v2');
                        input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                        setTimeout(() => {
                          const modalTitleAfterEnter =
                            modal.querySelector('[data-testid="acp-card-title"]')?.textContent?.trim() ?? '';
                          resolve({ modalStillOpenAfterEsc, modalTitleAfterEnter });
                        }, 80);
                      }, 60);
                    }, 60);
                  }, 60);
                }, 80);
              });
            })()`);
            expect(focusRename.modalStillOpenAfterEsc).toBe(true);
            expect(focusRename.modalTitleAfterEnter).toBe('Release Readiness v2');

            // 8. Reload page and verify renamed title persisted in storage
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });
            const persistedTitle = await page.evalJson<string>(`(() => {
              return document.querySelector('[data-session-id="acp-vis-idle"] [data-testid="acp-card-title"]')?.textContent?.trim() ?? '';
            })()`);
            expect(persistedTitle).toBe('Release Readiness v2');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    35000,
  );
});
