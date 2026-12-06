import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: ACP Multi-Session Concurrent Cards Browser E2E', () => {
  browserIt(
    'creates concurrent multi-engine cards, persists dragged positions, collapses groups, approves inline permissions, queues prompts, and opens focus modal with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open "+ 添加卡片" popover and create two ACP session cards (Claude Code + Codex) in distinct directories
            const created = await page.evalJson<{
              count: number;
              engines: (string | null)[];
              texts: string[];
              ids: string[];
            }>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const cwdInput1 = document.querySelector(
                    '[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]',
                  );
                  setVal(cwdInput1, '/tmp/projects/api-server');
                  document.querySelector('.add-card-acp-section button[type="submit"]').click();

                  setTimeout(() => {
                    document.querySelector('.canvas-add-card-btn').click();
                    setTimeout(() => {
                      const chips = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                      chips.find((el) => el.textContent.includes('Codex')).click();
                      const cwdInput2 = document.querySelector(
                        '[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]',
                      );
                      setVal(cwdInput2, '/tmp/projects/web-client');
                      document.querySelector('.add-card-acp-section button[type="submit"]').click();

                      setTimeout(() => {
                        const cards = Array.from(document.querySelectorAll('.acp-session-card'));
                        resolve({
                          count: cards.length,
                          engines: cards.map((c) => c.getAttribute('data-acp-engine')),
                          texts: cards.map((c) => c.querySelector('.acp-cwd-pill')?.textContent ?? ''),
                          ids: cards.map((c) => c.getAttribute('data-session-id') ?? ''),
                        });
                      }, 120);
                    }, 80);
                  }, 120);
                }, 80);
              });
            })()`);

            expect(created.count).toBe(2);
            expect(created.engines).toEqual(['claude', 'codex']);
            expect(created.texts).toEqual(['api-server', 'web-client']);

            const [sid1, sid2] = created.ids;

            // 2. Drag card 1 via CDP pointer events and verify coordinates persist across reload
            const beforeBox = await page.evalJson<{ x: number; y: number; w: number; h: number }>(`(() => {
              const header = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"] .acp-card-header');
              const r = header.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: beforeBox.x,
              y: beforeBox.y,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: beforeBox.x,
              y: beforeBox.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: beforeBox.x + 80,
              y: beforeBox.y + 60,
              button: 'left',
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: beforeBox.x + 80,
              y: beforeBox.y + 60,
              button: 'left',
              clickCount: 1,
            });

            const afterDragPos = await page.evalJson<{ left: number; top: number }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
              return {
                left: parseFloat(card.style.left || '0'),
                top: parseFloat(card.style.top || '0'),
              };
            })()`);
            expect(afterDragPos.left).toBeGreaterThan(0);

            await page.reload({ waitAfterLoadMs: 600 });
            const reloadedPos = await page.evalJson<{ left: number; top: number; count: number }>(`(() => {
              const cards = document.querySelectorAll('.acp-session-card');
              const card1 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
              return {
                count: cards.length,
                left: parseFloat(card1?.style.left || '0'),
                top: parseFloat(card1?.style.top || '0'),
              };
            })()`);
            expect(reloadedPos.count).toBe(2);
            expect(reloadedPos.left).toBe(afterDragPos.left);
            expect(reloadedPos.top).toBe(afterDragPos.top);

            // 3. Stream concurrent ACP events into both cards: collapsed thoughts & tools + inline permission approval
            const streamResult = await page.evalJson<{
              thoughtExpandedBefore: string | null;
              toolExpandedBefore: string | null;
              toolSummary: string;
              card1Status: string | null;
              permBtnCount: number;
              card2Status: string | null;
            }>(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'statusChanged', status: 'running' },
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'thoughtChunk', text: '正在定位 JWT 校验链' },
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'thoughtChunk', text: '\\n检查刷新令牌流程' },
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'toolCall', toolCallId: 't1', title: '读取 auth.ts', status: 'completed', toolKind: 'read' },
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'toolCall', toolCallId: 't2', title: '运行单测套件', status: 'completed', toolKind: 'execute' },
                  { sessionId: ${JSON.stringify(sid1)}, kind: 'permissionRequest', requestId: 'req-1', title: '允许修改 src/auth.ts 吗？', options: [] },
                  { sessionId: ${JSON.stringify(sid2)}, kind: 'statusChanged', status: 'running' },
                  { sessionId: ${JSON.stringify(sid2)}, kind: 'toolCall', toolCallId: 't3', title: '构建前端产物', status: 'in_progress', toolKind: 'execute' },
                ],
              }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  const c1 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
                  const c2 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid2)} + '"]');
                  const thoughtBtn = c1.querySelector('.acp-thought-group .acp-collapse-trigger');
                  const toolBtn = c1.querySelector('.acp-tool-group .acp-collapse-trigger');
                  resolve({
                    thoughtExpandedBefore: thoughtBtn?.getAttribute('aria-expanded') ?? null,
                    toolExpandedBefore: toolBtn?.getAttribute('aria-expanded') ?? null,
                    toolSummary: toolBtn?.textContent ?? '',
                    card1Status: c1?.getAttribute('data-acp-status') ?? null,
                    permBtnCount: c1.querySelectorAll('.acp-perm-btn').length,
                    card2Status: c2?.getAttribute('data-acp-status') ?? null,
                  });
                }, 100);
              });
            })()`);

            expect(streamResult.thoughtExpandedBefore).toBe('false');
            expect(streamResult.toolExpandedBefore).toBe('false');
            expect(streamResult.toolSummary).toMatch(/已执行 2 步|2 steps/);
            expect(streamResult.card1Status).toBe('waiting');
            expect(streamResult.permBtnCount).toBe(3);
            expect(streamResult.card2Status).toBe('running');

            // 4. Expand tool group, approve inline permission ("允许一次"), and open "展开专注阅读" modal
            const interactionResult = await page.evalJson<{
              expandedSteps: number;
              card1AfterApprove: string | null;
              resolvedText: string;
              focusOpen: boolean;
              focusTitle: string;
            }>(`(() => {
              const c1 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
              c1.querySelector('.acp-tool-group .acp-collapse-trigger').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const steps = c1.querySelectorAll('.acp-tool-step-row').length;
                  c1.querySelector('.acp-perm-btn.is-once').click();
                  setTimeout(() => {
                    const resolved = c1.querySelector('.acp-permission-box')?.textContent ?? '';
                    c1.querySelector('.acp-focus-btn').click();
                    setTimeout(() => {
                      const modal = document.querySelector('.acp-focus-modal');
                      resolve({
                        expandedSteps: steps,
                        card1AfterApprove: c1.getAttribute('data-acp-status'),
                        resolvedText: resolved,
                        focusOpen: Boolean(modal),
                        focusTitle: modal?.querySelector('.acp-focus-header')?.textContent ?? '',
                      });
                    }, 80);
                  }, 120);
                }, 60);
              });
            })()`);

            expect(interactionResult.expandedSteps).toBe(2);
            expect(interactionResult.card1AfterApprove).toBe('done');
            expect(interactionResult.resolvedText).toMatch(/已允许一次|Allowed once/);
            expect(interactionResult.focusOpen).toBe(true);
            expect(interactionResult.focusTitle).toContain('api-server');

            // 5. Close focus modal and queue a prompt on running card 2, then finish turn to observe queue drain
            const queueResult = await page.evalJson<{
              focusClosed: boolean;
              queuedText: string;
              finalCard2Status: string | null;
              card2AssistantText: string;
            }>(`(() => {
              document.querySelector('.acp-focus-modal button.ghost-btn').click();
              const c2 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid2)} + '"]');
              const input = c2.querySelector('.acp-composer-input');
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(input, '补充一条回归用例');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              c2.querySelector('.acp-composer-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

              return new Promise((resolve) => {
                setTimeout(() => {
                  const queued = c2.querySelector('.acp-queue-item')?.textContent ?? '';
                  window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                    detail: { sessionId: ${JSON.stringify(sid2)}, kind: 'turnFinished', stopReason: 'end_turn' },
                  }));
                  setTimeout(() => {
                    resolve({
                      focusClosed: !document.querySelector('.acp-focus-modal'),
                      queuedText: queued,
                      finalCard2Status: c2.getAttribute('data-acp-status'),
                      card2AssistantText: c2.querySelector('.acp-timeline-scroll')?.textContent ?? '',
                    });
                  }, 520);
                }, 80);
              });
            })()`);

            expect(queueResult.focusClosed).toBe(true);
            expect(queueResult.queuedText).toContain('补充一条回归用例');
            expect(queueResult.finalCard2Status).toBe('done');
            expect(queueResult.card2AssistantText).toContain('补充一条回归用例');

            // 6. Open Agent Drawer and verify context strip & card canvas attributes in default vs developer mode
            const drawerDefault = await page.evalJson<{
              hasCardCanvasAttr: boolean;
              stripText: string;
              devCoordsVisible: boolean;
            }>(`(() => {
              const card1 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const strip = document.querySelector('[data-testid="acp-drawer-context-strip"]');
                  resolve({
                    hasCardCanvasAttr: card1?.getAttribute('data-canvas-id') === 'default',
                    stripText: strip?.textContent ?? '',
                    devCoordsVisible: Boolean(document.querySelector('[data-testid="acp-drawer-dev-coords"]')),
                  });
                }, 80);
              });
            })()`);

            expect(drawerDefault.hasCardCanvasAttr).toBe(true);
            expect(drawerDefault.stripText).toMatch(/2 个会话|2 sessions/);
            expect(drawerDefault.devCoordsVisible).toBe(false);
            expect(drawerDefault.stripText).not.toContain('acp.list');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );

  browserIt(
    'configures maxConcurrentAcpSessions, displays dispatch source badges, and cancels running turn without losing history',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open Settings -> Agent tab using language-agnostic testids and update concurrency limit
            const settingsOutcome = await page.evalJson<{
              defaultPill: string;
              chipCount: number;
              updatedInputValue: string;
              persistedLimit: number | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-agent"]').click();
              await sleep(60);

              const box = document.querySelector('[data-testid="max-concurrent-acp-sessions-setting"]');
              if (!box) throw new Error('missing max-concurrent-acp-sessions-setting');
              const defaultPill = document.querySelector('[data-testid="max-concurrent-acp-pill"]')?.textContent ?? '';
              const chips = box.querySelectorAll('.chip-btn');
              document.querySelector('[data-testid="max-concurrent-acp-chip-6"]').click();
              await sleep(60);

              const input = document.querySelector('[data-testid="max-concurrent-acp-input"]');
              const persisted = JSON.parse(localStorage.getItem('pulse-hub:desktop-settings-preview') || '{}');
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(50);

              return {
                defaultPill,
                chipCount: chips.length,
                updatedInputValue: input?.value ?? '',
                persistedLimit: persisted?.maxConcurrentAcpSessions ?? null,
              };
            })()`);

            expect(settingsOutcome.chipCount).toBe(5);
            expect(settingsOutcome.defaultPill).toContain('4');
            expect(settingsOutcome.updatedInputValue).toBe('6');
            expect(settingsOutcome.persistedLimit).toBe(6);

            // Verify persisted across page reload
            await page.reload({ waitAfterLoadMs: 600 });
            const afterReloadValue = await page.evalJson<string>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-agent"]').click();
              await sleep(60);
              const val = document.querySelector('[data-testid="max-concurrent-acp-input"]')?.value ?? '';
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(40);
              return val;
            })()`);
            expect(afterReloadValue).toBe('6');

            // 2. Create two ACP cards (Coordinator + Child) and verify dispatched source pills + queued source + cancel preserving history
            const dispatchOutcome = await page.evalJson<{
              spawnSourceKind: string | null;
              spawnSourceSession: string | null;
              sendSourceText: string;
              queuedSourceText: string;
              statusBeforeCancel: string | null;
              statusAfterCancel: string | null;
              preservedUserMessages: number;
              preservedAssistantMessages: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              const inputs1 = document.querySelectorAll('.add-card-acp-fields input');
              setVal(inputs1[0], '/tmp/coordinator');
              setVal(inputs1[1], 'Coordinator');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              const inputs2 = document.querySelectorAll('.add-card-acp-fields input');
              setVal(inputs2[0], '/tmp/worker');
              setVal(inputs2[1], 'Worker');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              const cards = Array.from(document.querySelectorAll('.acp-session-card'));
              const coordId = cards[0].getAttribute('data-session-id');
              const workerCard = cards[1];
              const workerId = workerCard.getAttribute('data-session-id');

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  {
                    sessionId: workerId,
                    kind: 'userPrompt',
                    promptId: 'p-1',
                    text: 'Initial spawned task',
                    source: { kind: 'acp.spawn', sessionId: coordId, label: 'Coordinator' }
                  },
                  {
                    sessionId: workerId,
                    kind: 'textChunk',
                    text: 'Completed initial task'
                  },
                  {
                    sessionId: workerId,
                    kind: 'turnFinished',
                    stopReason: 'end_turn'
                  },
                  {
                    sessionId: workerId,
                    kind: 'statusChanged',
                    status: 'running'
                  },
                  {
                    sessionId: workerId,
                    kind: 'userPrompt',
                    promptId: 'p-2',
                    text: 'Follow-up command',
                    source: { kind: 'acp.send', sessionId: coordId, label: 'Coordinator' }
                  },
                  {
                    sessionId: workerId,
                    kind: 'queueUpdated',
                    queuedPrompts: [
                      {
                        id: 'q-1',
                        text: 'Queued follow-up',
                        source: { kind: 'acp.send', sessionId: coordId, label: 'Coordinator' },
                      }
                    ]
                  }
                ]
              }));
              await sleep(90);

              const badges = workerCard.querySelectorAll('.acp-msg-dispatch-source');
              const queuedSource = workerCard.querySelector('.acp-queue-source');
              const statusBeforeCancel = workerCard.getAttribute('data-acp-status');

              workerCard.querySelector('.acp-cancel-btn').click();
              await sleep(80);

              return {
                spawnSourceKind: badges[0]?.getAttribute('data-dispatch-source-kind') ?? null,
                spawnSourceSession: badges[0]?.getAttribute('data-dispatch-source-session') ?? null,
                sendSourceText: badges[1]?.textContent ?? '',
                queuedSourceText: queuedSource?.textContent ?? '',
                statusBeforeCancel,
                statusAfterCancel: workerCard.getAttribute('data-acp-status'),
                preservedUserMessages: workerCard.querySelectorAll('.acp-msg-user').length,
                preservedAssistantMessages: workerCard.querySelectorAll('.acp-msg-assistant').length,
              };
            })()`);

            expect(dispatchOutcome.spawnSourceKind).toBe('acp.spawn');
            expect(dispatchOutcome.spawnSourceSession).toBeTruthy();
            expect(dispatchOutcome.sendSourceText).toContain('Coordinator');
            expect(dispatchOutcome.queuedSourceText).toContain('Coordinator');
            expect(dispatchOutcome.statusBeforeCancel).toBe('running');
            expect(dispatchOutcome.statusAfterCancel).toBe('idle');
            expect(dispatchOutcome.preservedUserMessages).toBe(2);
            expect(dispatchOutcome.preservedAssistantMessages).toBe(1);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
