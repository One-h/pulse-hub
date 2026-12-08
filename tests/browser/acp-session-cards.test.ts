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
                          texts: cards.map((c) => c.querySelector('.acp-cwd-leaf')?.textContent ?? ''),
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

            // 3. Stream concurrent ACP events into both cards: collapsed process group + inline permission approval
            const streamResult = await page.evalJson<{
              processExpandedBefore: string | null;
              processSummary: string;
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
                  const processBtn = c1.querySelector('.acp-process-group .acp-collapse-trigger');
                  resolve({
                    processExpandedBefore: processBtn?.getAttribute('aria-expanded') ?? null,
                    processSummary: processBtn?.textContent ?? '',
                    card1Status: c1?.getAttribute('data-acp-status') ?? null,
                    permBtnCount: c1.querySelectorAll('.acp-perm-btn').length,
                    card2Status: c2?.getAttribute('data-acp-status') ?? null,
                  });
                }, 100);
              });
            })()`);

            expect(streamResult.processExpandedBefore).toBe('false');
            expect(streamResult.processSummary).toMatch(/工具 2 步|2 tools/);
            expect(streamResult.card1Status).toBe('waiting');
            expect(streamResult.permBtnCount).toBe(3);
            expect(streamResult.card2Status).toBe('running');

            // 4. Expand process group, approve inline permission ("允许一次"), and open "展开专注阅读" modal
            const interactionResult = await page.evalJson<{
              expandedSteps: number;
              card1AfterApprove: string | null;
              resolvedText: string;
              focusOpen: boolean;
              focusTitle: string;
            }>(`(() => {
              const c1 = document.querySelector('[data-session-id="' + ${JSON.stringify(sid1)} + '"]');
              c1.querySelector('.acp-process-group .acp-collapse-trigger').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const steps = c1.querySelectorAll('.acp-tool-step-row').length;
                  c1.querySelector('.acp-perm-btn.is-once').click();
                  setTimeout(() => {
                    const resolved =
                      c1.querySelector('.acp-process-perm-row, .acp-permission-box')?.textContent ??
                      '';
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
              const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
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
            expect(drawerDefault.stripText).not.toContain('acp_list');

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
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/coordinator');
              setVal(document.querySelector('.add-card-acp-fields input'), 'Coordinator');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/worker');
              setVal(document.querySelector('.add-card-acp-fields input'), 'Worker');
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
                    source: { kind: 'acp_spawn', sessionId: coordId, label: 'Coordinator' }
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
                    source: { kind: 'acp_send', sessionId: coordId, label: 'Coordinator' }
                  },
                  {
                    sessionId: workerId,
                    kind: 'queueUpdated',
                    queuedPrompts: [
                      {
                        id: 'q-1',
                        text: 'Queued follow-up',
                        source: { kind: 'acp_send', sessionId: coordId, label: 'Coordinator' },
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

            expect(dispatchOutcome.spawnSourceKind).toBe('acp_spawn');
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

  browserIt(
    'supports model switching with graceful fallback, permission modes, double-click focus & Esc exit, archive/restore, permanent delete, and recent CWD dropdown',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Create a dynamic-model card (Claude) and single-model read-only card (AGY)
            const setupCards = await page.evalJson<{
              ids: string[];
              recentCount: number;
              claudeHasSelect: boolean;
              agyHasReadonly: boolean;
              agyHasSelect: boolean;
            }>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              return (async () => {
                document.querySelector('.canvas-add-card-btn').click();
                await delay(80);
                setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/work/repo-alpha');
                document.querySelector('.add-card-acp-section button[type="submit"]').click();
                await delay(120);

                document.querySelector('.canvas-add-card-btn').click();
                await delay(80);
                const chips = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                chips.find((el) => el.textContent.includes('AGY')).click();
                setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/work/repo-beta');
                document.querySelector('.add-card-acp-section button[type="submit"]').click();
                await delay(120);

                // Re-open add-card popover to inspect recent directory dropdown
                document.querySelector('.canvas-add-card-btn').click();
                await delay(80);
                document.querySelector('[data-testid="acp-recent-cwds-toggle"]').click();
                await delay(60);
                const recentCount = document.querySelectorAll('[data-testid="acp-recent-cwd-item"]').length;
                // Pick first recent item (repo-beta), then remove it to test single-item delete
                const removeBtns = document.querySelectorAll('[data-testid="acp-recent-cwd-remove"]');
                if (removeBtns[0]) removeBtns[0].click();
                await delay(60);
                document.querySelector('.add-card-popover button[aria-label]').click();
                await delay(60);

                const claudeCard = document.querySelector('.acp-session-card[data-acp-engine="claude"]');
                const agyCard = document.querySelector('.acp-session-card[data-acp-engine="agy"]');
                return {
                  ids: [
                    claudeCard?.getAttribute('data-session-id') ?? '',
                    agyCard?.getAttribute('data-session-id') ?? '',
                  ],
                  recentCount,
                  claudeHasSelect: Boolean(claudeCard?.querySelector('[data-testid="acp-model-select"]')),
                  agyHasReadonly: Boolean(agyCard?.querySelector('[data-testid="acp-model-readonly"]')),
                  agyHasSelect: Boolean(agyCard?.querySelector('[data-testid="acp-model-select"]')),
                };
              })();
            })()`);

            expect(setupCards.ids[0]).toBeTruthy();
            expect(setupCards.ids[1]).toBeTruthy();
            expect(setupCards.recentCount).toBe(2);
            expect(setupCards.claudeHasSelect).toBe(true);
            expect(setupCards.agyHasReadonly).toBe(true);
            expect(setupCards.agyHasSelect).toBe(false);

            const [claudeId, agyId] = setupCards.ids;

            // 2. Switch Claude model to claude-opus-4-1 and permission mode to read_only -> run mutating prompt (blocked, no permission popup), then auto_session -> run mutating prompt (auto-approved)
            const modeAndModelResult = await page.evalJson<{
              selectedModel: string | null;
              readOnlyStatus: string | null;
              readOnlyPermBoxes: number;
              readOnlyBody: string;
              autoStatus: string | null;
              autoBody: string;
            }>(`(() => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const setInput = (el, val) => {
                const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              return (async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
                const select = card.querySelector('[data-testid="acp-model-select"]');
                select.value = 'claude-opus-4-1';
                select.dispatchEvent(new Event('change', { bubbles: true }));
                await delay(60);

                card.querySelector('[data-testid="acp-perm-mode-read_only"]').click();
                await delay(60);

                const input = card.querySelector('.acp-composer-input');
                setInput(input, 'edit config permission');
                card.querySelector('.acp-composer-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
                await delay(460);

                const readOnlyStatus = card.getAttribute('data-acp-status');
                const readOnlyPermBoxes = card.querySelectorAll('.acp-permission-box').length;
                const readOnlyBody = card.querySelector('.acp-timeline-scroll')?.textContent ?? '';

                card.querySelector('[data-testid="acp-perm-mode-auto_session"]').click();
                await delay(60);
                setInput(input, 'write file permission');
                card.querySelector('.acp-composer-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
                await delay(460);

                return {
                  selectedModel: select.value,
                  readOnlyStatus,
                  readOnlyPermBoxes,
                  readOnlyBody,
                  autoStatus: card.getAttribute('data-acp-status'),
                  autoBody: card.querySelector('.acp-timeline-scroll')?.textContent ?? '',
                };
              })();
            })()`);

            expect(modeAndModelResult.selectedModel).toBe('claude-opus-4-1');
            expect(modeAndModelResult.readOnlyStatus).toBe('done');
            expect(modeAndModelResult.readOnlyPermBoxes).toBe(0);
            expect(modeAndModelResult.readOnlyBody).toMatch(/只读规划模式|Read-Only Plan/);
            expect(modeAndModelResult.autoStatus).toBe('done');
            expect(modeAndModelResult.autoBody).toContain('claude-opus-4-1');

            // 3. Reload and verify model, permission mode, timeline, and removed recent CWD persisted
            await page.reload({ waitAfterLoadMs: 600 });
            const persisted = await page.evalJson<{
              modelVal: string | null;
              autoActive: string | null;
              timelineText: string;
              remainingRecents: number;
            }>(`(() => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              return (async () => {
                const card = document.querySelector('[data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
                document.querySelector('.canvas-add-card-btn').click();
                await delay(70);
                document.querySelector('[data-testid="acp-recent-cwds-toggle"]').click();
                await delay(50);
                const remainingRecents = document.querySelectorAll('[data-testid="acp-recent-cwd-item"]').length;
                document.querySelector('.add-card-popover button[aria-label]').click();
                await delay(50);
                return {
                  modelVal: card?.querySelector('[data-testid="acp-model-select"]')?.value ?? null,
                  autoActive: card?.querySelector('[data-testid="acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null,
                  timelineText: card?.querySelector('.acp-timeline-scroll')?.textContent ?? '',
                  remainingRecents,
                };
              })();
            })()`);

            expect(persisted.modelVal).toBe('claude-opus-4-1');
            expect(persisted.autoActive).toBe('true');
            expect(persisted.timelineText).toContain('write file permission');
            expect(persisted.remainingRecents).toBe(1);

            // 4. Double-click guard + header double-click focus + Esc exit
            const targets = await page.evalJson<{
              bodyPt: { x: number; y: number };
              permBtnPt: { x: number; y: number };
              headerPt: { x: number; y: number };
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
              const bodyRect = card.querySelector('.acp-timeline-scroll').getBoundingClientRect();
              const permRect = card.querySelector('[data-testid="acp-perm-mode-ask"]').getBoundingClientRect();
              const headerRect = card.querySelector('.acp-header-meta').getBoundingClientRect();
              return {
                bodyPt: { x: bodyRect.left + bodyRect.width / 2, y: bodyRect.top + 30 },
                permBtnPt: { x: permRect.left + permRect.width / 2, y: permRect.top + permRect.height / 2 },
                headerPt: { x: headerRect.left + headerRect.width / 2, y: headerRect.top + headerRect.height / 2 },
              };
            })()`);

            const dblClickAt = async (x: number, y: number) => {
              for (const clickCount of [1, 2]) {
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mousePressed',
                  x,
                  y,
                  button: 'left',
                  clickCount,
                });
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mouseReleased',
                  x,
                  y,
                  button: 'left',
                  clickCount,
                });
              }
            };

            // Double-clicking timeline body or control button must NOT open Focus Modal
            await dblClickAt(targets.bodyPt.x, targets.bodyPt.y);
            await dblClickAt(targets.permBtnPt.x, targets.permBtnPt.y);
            const focusAfterGuard = await page.evalJson<boolean>(
              `Boolean(document.querySelector('.acp-focus-modal'))`,
            );
            expect(focusAfterGuard).toBe(false);

            // Restore auto_session before header dblclick test since clicking ask button changed mode
            await page.evalJson(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
              card.querySelector('[data-testid="acp-perm-mode-auto_session"]').click();
              return true;
            })()`);

            // Double-clicking header non-button meta opens Focus Modal
            await dblClickAt(targets.headerPt.x, targets.headerPt.y);
            const focusOpened = await page.evalJson<{
              open: boolean;
              modalModel: string | null;
              modalAutoActive: string | null;
            }>(`new Promise((resolve) => setTimeout(() => {
              const modal = document.querySelector('.acp-focus-modal');
              resolve({
                open: Boolean(modal),
                modalModel: modal?.querySelector('[data-testid="acp-model-select"]')?.value ?? null,
                modalAutoActive: modal?.querySelector('[data-testid="acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null,
              });
            }, 80))`);

            expect(focusOpened.open).toBe(true);
            expect(focusOpened.modalModel).toBe('claude-opus-4-1');
            expect(focusOpened.modalAutoActive).toBe('true');

            // Press Escape to close Focus Modal
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
            });
            const focusAfterEsc = await page.evalJson<boolean>(
              `new Promise((resolve) => setTimeout(() => resolve(Boolean(document.querySelector('.acp-focus-modal'))), 80))`,
            );
            expect(focusAfterEsc).toBe(false);

            // 5. Close both cards (archives them), inspect Archived section, restore Claude (with timeline), cancel & confirm delete AGY permanently
            const archiveAndRestore = await page.evalJson<{
              visibleAfterArchive: number;
              archivedCountBeforeRestore: number;
              visibleAfterRestore: number;
              restoredTimeline: string;
              restoredModel: string | null;
              archivedAfterCancel: number;
              archivedAfterConfirm: number;
            }>(`(() => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              return (async () => {
                document.querySelector('[data-session-id="' + ${JSON.stringify(claudeId)} + '"] button.mini-btn-danger').click();
                document.querySelector('[data-session-id="' + ${JSON.stringify(agyId)} + '"] button.mini-btn-danger').click();
                await delay(100);
                const visibleAfterArchive = document.querySelectorAll('.acp-session-card').length;

                document.querySelector('.canvas-add-card-btn').click();
                await delay(80);
                const archivedCountBeforeRestore = document.querySelectorAll('[data-testid="acp-archived-item"]').length;

                const claudeArchivedRow = document.querySelector('[data-testid="acp-archived-item"][data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
                claudeArchivedRow.querySelector('[data-testid="acp-restore-session-btn"]').click();
                await delay(120);

                const restoredCard = document.querySelector('.acp-session-card[data-session-id="' + ${JSON.stringify(claudeId)} + '"]');
                const visibleAfterRestore = document.querySelectorAll('.acp-session-card').length;
                const restoredTimeline = restoredCard?.querySelector('.acp-timeline-scroll')?.textContent ?? '';
                const restoredModel = restoredCard?.querySelector('[data-testid="acp-model-select"]')?.value ?? null;

                document.querySelector('.canvas-add-card-btn').click();
                await delay(80);
                const agyRow = document.querySelector('[data-testid="acp-archived-item"][data-session-id="' + ${JSON.stringify(agyId)} + '"]');
                agyRow.querySelector('[data-testid="acp-delete-archived-btn"]').click();
                await delay(50);
                agyRow.querySelector('[data-testid="acp-cancel-delete-archived-btn"]').click();
                await delay(50);
                const archivedAfterCancel = document.querySelectorAll('[data-testid="acp-archived-item"]').length;

                agyRow.querySelector('[data-testid="acp-delete-archived-btn"]').click();
                await delay(50);
                document.querySelector('[data-testid="acp-confirm-delete-archived-btn"]').click();
                await delay(80);
                const archivedAfterConfirm = document.querySelectorAll('[data-testid="acp-archived-item"]').length;

                return {
                  visibleAfterArchive,
                  archivedCountBeforeRestore,
                  visibleAfterRestore,
                  restoredTimeline,
                  restoredModel,
                  archivedAfterCancel,
                  archivedAfterConfirm,
                };
              })();
            })()`);

            expect(archiveAndRestore.visibleAfterArchive).toBe(0);
            expect(archiveAndRestore.archivedCountBeforeRestore).toBe(2);
            expect(archiveAndRestore.visibleAfterRestore).toBe(1);
            expect(archiveAndRestore.restoredTimeline).toContain('write file permission');
            expect(archiveAndRestore.restoredModel).toBe('claude-opus-4-1');
            expect(archiveAndRestore.archivedAfterCancel).toBe(1);
            expect(archiveAndRestore.archivedAfterConfirm).toBe(0);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );

  browserIt(
    'configures global defaultAcpPermissionMode, pre-selects in Add Card and AcpDrawer, and supports manual override before launch',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open Settings -> Agent tab, check default 'ask', switch to 'plan', verify persisted
            const settingsFlow = await page.evalJson<{
              initialAskActive: string | null;
              planActiveAfterClick: string | null;
              persistedDefaultMode: string | null;
              initialAutoResumeChecked: boolean | null;
              initialAutoResumePill: string | null;
              afterToggleAutoResumeChecked: boolean | null;
              afterToggleAutoResumePill: string | null;
              persistedAutoResume: boolean | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-agent"]').click();
              await sleep(60);

              const initialAskActive =
                document.querySelector('[data-testid="default-acp-permission-option-ask"]')?.getAttribute('data-active') ?? null;

              const autoToggle = document.querySelector('[data-testid="auto-resume-acp-toggle"]');
              const initialAutoResumeChecked = autoToggle ? Boolean(autoToggle.checked) : null;
              const initialAutoResumePill =
                document.querySelector('[data-testid="auto-resume-acp-pill"]')?.textContent?.trim() ?? null;
              autoToggle?.click();
              await sleep(50);
              const afterToggleAutoResumeChecked = autoToggle ? Boolean(autoToggle.checked) : null;
              const afterToggleAutoResumePill =
                document.querySelector('[data-testid="auto-resume-acp-pill"]')?.textContent?.trim() ?? null;

              document.querySelector('[data-testid="default-acp-permission-option-plan"]').click();
              await sleep(60);

              const planActiveAfterClick =
                document.querySelector('[data-testid="default-acp-permission-option-plan"]')?.getAttribute('data-active') ?? null;
              const persisted = JSON.parse(localStorage.getItem('pulse-hub:desktop-settings-preview') || '{}');
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(50);

              return {
                initialAskActive,
                planActiveAfterClick,
                persistedDefaultMode: persisted?.defaultAcpPermissionMode ?? null,
                initialAutoResumeChecked,
                initialAutoResumePill,
                afterToggleAutoResumeChecked,
                afterToggleAutoResumePill,
                persistedAutoResume:
                  typeof persisted?.autoResumeAcpSessionsOnRestart === 'boolean'
                    ? persisted.autoResumeAcpSessionsOnRestart
                    : null,
              };
            })()`);

            expect(settingsFlow.initialAskActive).toBe('true');
            expect(settingsFlow.planActiveAfterClick).toBe('true');
            expect(settingsFlow.persistedDefaultMode).toBe('plan');
            expect(settingsFlow.initialAutoResumeChecked).toBe(true);
            expect(settingsFlow.initialAutoResumePill).toMatch(/^(已开启|Enabled)$/);
            expect(settingsFlow.afterToggleAutoResumeChecked).toBe(false);
            expect(settingsFlow.afterToggleAutoResumePill).toMatch(/^(已关闭|Disabled)$/);
            expect(settingsFlow.persistedAutoResume).toBe(false);

            // 2. Reload page, verify Settings -> Agent keeps 'plan' and autoResume=false, then restore autoResume=true
            await page.reload({ waitAfterLoadMs: 600 });

            const inheritAndOverride = await page.evalJson<{
              reloadedPlanActive: string | null;
              reloadedAutoResumeChecked: boolean | null;
              restoredAutoResumeChecked: boolean | null;
              addPreselectedReadOnly: string | null;
              card1ReadOnlyActive: string | null;
              card2OverrideAutoActive: string | null;
              drawerInitialReadOnly: string | null;
              drawerSwitchedAsk: string | null;
              drawerAttrAfterSwitch: string | null;
              addPreselectedAfterAutoDefault: string | null;
              drawerKeptOverrideAsk: string | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-agent"]').click();
              await sleep(60);
              const reloadedPlanActive =
                document.querySelector('[data-testid="default-acp-permission-option-plan"]')?.getAttribute('data-active') ?? null;
              const autoToggleReloaded = document.querySelector('[data-testid="auto-resume-acp-toggle"]');
              const reloadedAutoResumeChecked = autoToggleReloaded ? Boolean(autoToggleReloaded.checked) : null;
              autoToggleReloaded?.click();
              await sleep(50);
              const restoredAutoResumeChecked = autoToggleReloaded ? Boolean(autoToggleReloaded.checked) : null;
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(50);

              // Open Add Card -> verify read_only pre-selected and create Card 1 with default
              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              const addPreselectedReadOnly =
                document.querySelector('[data-testid="add-acp-perm-mode-read_only"]')?.getAttribute('data-active') ?? null;
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/default-plan-card');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              // Re-open Add Card -> override to auto_session before creation -> Card 2 gets auto_session
              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              document.querySelector('[data-testid="add-acp-perm-mode-auto_session"]').click();
              await sleep(40);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/override-auto-card');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              const cards = Array.from(document.querySelectorAll('.acp-session-card'));
              const card1ReadOnlyActive =
                cards[0]?.querySelector('[data-testid="acp-perm-mode-read_only"]')?.getAttribute('data-active') ?? null;
              const card2OverrideAutoActive =
                cards[1]?.querySelector('[data-testid="acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null;

              // Open AcpDrawer -> verify inherited read_only, then switch to ask in drawer top bar
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await sleep(80);
              const drawerInitialReadOnly =
                document.querySelector('[data-testid="drawer-acp-perm-mode-read_only"]')?.getAttribute('data-active') ?? null;
              document.querySelector('[data-testid="drawer-acp-perm-mode-ask"]').click();
              await sleep(50);
              const drawerSwitchedAsk =
                document.querySelector('[data-testid="drawer-acp-perm-mode-ask"]')?.getAttribute('data-active') ?? null;
              const drawerAttrAfterSwitch =
                document.querySelector('.acp-drawer')?.getAttribute('data-permission-mode') ?? null;

              // Change Settings -> Agent default to auto_allow -> verify Add Card syncs immediately while manually overridden drawer stays ask
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-agent"]').click();
              await sleep(60);
              document.querySelector('[data-testid="default-acp-permission-option-auto_allow"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(50);

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              const addPreselectedAfterAutoDefault =
                document.querySelector('[data-testid="add-acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null;
              const drawerKeptOverrideAsk =
                document.querySelector('[data-testid="drawer-acp-perm-mode-ask"]')?.getAttribute('data-active') ?? null;

              return {
                reloadedPlanActive,
                reloadedAutoResumeChecked,
                restoredAutoResumeChecked,
                addPreselectedReadOnly,
                card1ReadOnlyActive,
                card2OverrideAutoActive,
                drawerInitialReadOnly,
                drawerSwitchedAsk,
                drawerAttrAfterSwitch,
                addPreselectedAfterAutoDefault,
                drawerKeptOverrideAsk,
              };
            })()`);

            expect(inheritAndOverride.reloadedPlanActive).toBe('true');
            expect(inheritAndOverride.reloadedAutoResumeChecked).toBe(false);
            expect(inheritAndOverride.restoredAutoResumeChecked).toBe(true);
            expect(inheritAndOverride.addPreselectedReadOnly).toBe('true');
            expect(inheritAndOverride.card1ReadOnlyActive).toBe('true');
            expect(inheritAndOverride.card2OverrideAutoActive).toBe('true');
            expect(inheritAndOverride.drawerInitialReadOnly).toBe('true');
            expect(inheritAndOverride.drawerSwitchedAsk).toBe('true');
            expect(inheritAndOverride.drawerAttrAfterSwitch).toBe('ask');
            expect(inheritAndOverride.addPreselectedAfterAutoDefault).toBe('true');
            expect(inheritAndOverride.drawerKeptOverrideAsk).toBe('true');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );

  browserIt(
    'displays compact & full cwd with copy feedback on AcpSessionCard and AcpFocusModal, and fits narrow/edge layouts across themes and locales',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const path1 = '/Users/dev/repos/pulse-hub/worktrees/issue-120';
            const path2 = '/Users/dev/repos/agent-hub/worktrees/issue-120';

            const cardAndFocusCheck = await page.evalJson<{
              card1Compact: string;
              card2Compact: string;
              card1Title: string;
              card1DataCwd: string | null;
              copiedOnCardAttr: string | null;
              copiedOnCardText: string;
              copiedValue: string;
              focusOpenAfterCopyClick: boolean;
              focusCwdText: string;
              focusCwdTitle: string;
              copiedOnFocusAttr: string | null;
              copiedOnFocusText: string;
              focusCopiedValue: string;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              const copiedLog = [];
              try {
                Object.defineProperty(navigator, 'clipboard', {
                  configurable: true,
                  value: {
                    writeText: async (txt) => {
                      copiedLog.push(txt);
                    },
                  },
                });
              } catch {
                // fallback if navigator.clipboard is non-configurable
              }

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), ${JSON.stringify(path1)});
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), ${JSON.stringify(path2)});
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(120);

              const cards = Array.from(document.querySelectorAll('.acp-session-card'));
              const btn1 = cards[0].querySelector('[data-testid="acp-card-cwd-bar"] [data-testid="acp-cwd-copy-btn"]');
              const btn2 = cards[1].querySelector('[data-testid="acp-card-cwd-bar"] [data-testid="acp-cwd-copy-btn"]');
              const card1Compact = btn1.querySelector('[data-testid="acp-cwd-display"]')?.textContent ?? '';
              const card2Compact = btn2.querySelector('[data-testid="acp-cwd-display"]')?.textContent ?? '';
              const card1Title = btn1.getAttribute('title') ?? '';
              const card1DataCwd = btn1.getAttribute('data-cwd');

              btn1.click();
              await sleep(60);
              const copiedOnCardAttr = btn1.getAttribute('data-copied');
              const copiedOnCardText = btn1.textContent ?? '';
              const copiedValue = copiedLog[0] ?? '';
              const focusOpenAfterCopyClick = Boolean(document.querySelector('.acp-focus-modal'));

              cards[0].querySelector('.acp-focus-btn').click();
              await sleep(80);
              const focusBtn = document.querySelector('[data-testid="acp-focus-cwd-row"] [data-testid="acp-cwd-copy-btn"]');
              const focusCwdText = focusBtn.querySelector('[data-testid="acp-cwd-display"]')?.textContent ?? '';
              const focusCwdTitle = focusBtn.getAttribute('title') ?? '';
              focusBtn.click();
              await sleep(60);
              const copiedOnFocusAttr = focusBtn.getAttribute('data-copied');
              const copiedOnFocusText = focusBtn.textContent ?? '';
              const focusCopiedValue = copiedLog[1] ?? '';

              document.querySelector('.acp-focus-modal button.ghost-btn').click();
              await sleep(60);

              return {
                card1Compact,
                card2Compact,
                card1Title,
                card1DataCwd,
                copiedOnCardAttr,
                copiedOnCardText,
                copiedValue,
                focusOpenAfterCopyClick,
                focusCwdText,
                focusCwdTitle,
                copiedOnFocusAttr,
                copiedOnFocusText,
                focusCopiedValue,
              };
            })()`);

            expect(cardAndFocusCheck.card1Compact).toBe('…/worktrees/issue-120');
            expect(cardAndFocusCheck.card2Compact).toBe('…/worktrees/issue-120');
            expect(cardAndFocusCheck.card1Title).toContain(path1);
            expect(cardAndFocusCheck.card1DataCwd).toBe(path1);
            expect(cardAndFocusCheck.copiedOnCardAttr).toBe('true');
            expect(cardAndFocusCheck.copiedOnCardText).toMatch(/已复制|Copied/);
            expect(cardAndFocusCheck.copiedValue).toBe(path1);
            expect(cardAndFocusCheck.focusOpenAfterCopyClick).toBe(false);
            expect(cardAndFocusCheck.focusCwdText).toBe(path1);
            expect(cardAndFocusCheck.focusCwdTitle).toContain(path1);
            expect(cardAndFocusCheck.copiedOnFocusAttr).toBe('true');
            expect(cardAndFocusCheck.copiedOnFocusText).toMatch(/已复制|Copied/);
            expect(cardAndFocusCheck.focusCopiedValue).toBe(path1);

            // Verify narrow / edge-adapted single-column layout across all 4 themes & both locales (0 overlap/overflow)
            await page.evalJson(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(70);
              document.querySelector('[data-testid="settings-tab-desktop"]').click();
              await sleep(70);
              document.querySelector('[data-edge-slot="left"] .edge-test-btn').click();
              await sleep(220);
              return true;
            })()`);

            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 340,
              height: 760,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await page.evalJson(`new Promise((r) => setTimeout(r, 150))`);

            const layoutAudit = await page.evalJson<{
              edgeAdapted: string | null;
              themeChecks: Array<{
                idx: number;
                withinCard: boolean;
                noHeaderOverlap: boolean;
                leafVisible: boolean;
              }>;
              zhTitle: string;
              enTitle: string;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const edgeAdapted =
                document.querySelector('.hybrid-canvas-root')?.getAttribute('data-edge-adapted') ?? null;

              const themeChecks = [];
              for (let idx = 0; idx < 4; idx++) {
                document.querySelector('[data-testid="hud-settings-trigger"]').click();
                await sleep(60);
                document.querySelector('[data-testid="settings-tab-appearance"]').click();
                await sleep(60);
                document.querySelectorAll('.theme-option')[idx].click();
                await sleep(50);
                document.querySelector('[data-testid="settings-close-btn"]').click();
                await sleep(60);

                const card = document.querySelector('.acp-session-card');
                const cardRect = card.getBoundingClientRect();
                const headerMeta = card.querySelector('.acp-header-meta').getBoundingClientRect();
                const headerActions = card.querySelector('.widget-bar-actions').getBoundingClientRect();
                const cwdBar = card.querySelector('[data-testid="acp-card-cwd-bar"]').getBoundingClientRect();
                const leaf = card.querySelector('.acp-cwd-leaf').getBoundingClientRect();
                themeChecks.push({
                  idx,
                  withinCard:
                    cwdBar.right <= cardRect.right + 1 &&
                    headerActions.right <= cardRect.right + 1 &&
                    cwdBar.top >= headerMeta.bottom - 1,
                  noHeaderOverlap: headerMeta.right <= headerActions.left + 1,
                  leafVisible: leaf.width > 12 && leaf.height > 6,
                });
              }

              // Switch zh-CN and en-US via Settings -> Appearance
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-appearance"]').click();
              await sleep(60);
              document.querySelector('[data-testid="locale-option-zh-CN"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(60);
              const zhTitle =
                document
                  .querySelector('[data-testid="acp-card-cwd-bar"] [data-testid="acp-cwd-copy-btn"]')
                  ?.getAttribute('title') ?? '';

              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-appearance"]').click();
              await sleep(60);
              document.querySelector('[data-testid="locale-option-en-US"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(60);
              const enTitle =
                document
                  .querySelector('[data-testid="acp-card-cwd-bar"] [data-testid="acp-cwd-copy-btn"]')
                  ?.getAttribute('title') ?? '';

              return { edgeAdapted, themeChecks, zhTitle, enTitle };
            })()`);

            expect(layoutAudit.edgeAdapted).toBe('true');
            expect(layoutAudit.themeChecks).toHaveLength(4);
            for (const chk of layoutAudit.themeChecks) {
              expect(chk.withinCard, `theme #${chk.idx} overflowed card`).toBe(true);
              expect(chk.noHeaderOverlap, `theme #${chk.idx} header overlapped actions`).toBe(true);
              expect(chk.leafVisible, `theme #${chk.idx} cwd leaf collapsed`).toBe(true);
            }
            expect(layoutAudit.zhTitle).toContain(`工作目录：${path1}`);
            expect(layoutAudit.enTitle).toContain(`Working directory: ${path1}`);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );

  browserIt(
    'supports unified drawer timeline, FIFO queue, cancel, inline permission, model/perm/cwd sync, persistence across reload, and New Chat reset',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const firstPass = await page.evalJson<{
              timelineMode: string | null;
              canvasCardsBefore: number;
              updatedCwd: string | null;
              engineAfterSwitch: string;
              modelCount: number;
              switchedModel: string;
              permAttr: string | null;
              sawCancelWhileRunning: boolean;
              sawQueueItem: boolean;
              queueText: string;
              historyTextAfterQueue: string;
              cancelBtnGoneAfterCancel: boolean;
              permResolved: boolean;
              canvasCardsAfter: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await sleep(100);

              const drawer = document.querySelector('.acp-drawer');
              const messages = drawer.querySelector('[data-testid="acp-drawer-messages"]');
              const timelineMode = messages?.getAttribute('data-timeline-mode') ?? null;
              const canvasCardsBefore = document.querySelectorAll('.acp-session-card').length;

              // Update working directory via drawer CWD editor
              drawer.querySelector('[data-testid="acp-drawer-cwd-edit-btn"]').click();
              await sleep(40);
              setVal(drawer.querySelector('[data-testid="acp-drawer-cwd-input"]'), '/tmp/unified-drawer-repo');
              drawer.querySelector('[data-testid="acp-drawer-cwd-apply-btn"]').click();
              await sleep(60);
              const updatedCwd =
                drawer.querySelector('[data-testid="acp-cwd-copy-btn"]')?.getAttribute('data-cwd') ?? null;

              // Switch engine & model & permission mode
              const engineSel = drawer.querySelector('.agent-select');
              setSelect(engineSel, 'codex');
              await sleep(60);
              const modelSel = drawer.querySelector('[data-testid="acp-model-select"]');
              const modelOptions = Array.from(modelSel.options).map((o) => o.value);
              const targetModel = modelOptions[1] ?? modelOptions[0] ?? '';
              setSelect(modelSel, targetModel);
              await sleep(40);
              drawer.querySelector('[data-testid="drawer-acp-perm-mode-read_only"]').click();
              await sleep(40);
              const permAttrAfterReadOnly = drawer.getAttribute('data-permission-mode');

              // Send Prompt 1 + immediate queued Prompt 2
              const input = drawer.querySelector('.acp-composer-input');
              const sendForm = drawer.querySelector('.acp-composer-form');
              setVal(input, 'Check drawer timeline health');
              sendForm.requestSubmit();
              await sleep(25);
              const sawCancelWhileRunning = Boolean(drawer.querySelector('.acp-cancel-btn'));
              setVal(input, 'Second queued turn');
              sendForm.requestSubmit();
              await sleep(25);
              const queueEl = drawer.querySelector('.acp-queue-item .acp-queue-text');
              const sawQueueItem = Boolean(queueEl);
              const queueText = queueEl?.textContent ?? '';

              // Wait for both FIFO turns to finish
              await sleep(950);
              const historyTextAfterQueue = messages.textContent ?? '';

              // Start Turn 3 then immediately Cancel
              setVal(input, 'Long job to cancel');
              sendForm.requestSubmit();
              await sleep(30);
              drawer.querySelector('.acp-cancel-btn')?.click();
              await sleep(120);
              const cancelBtnGoneAfterCancel = !drawer.querySelector('.acp-cancel-btn');

              // Switch permission to ask & trigger inline permission approval
              drawer.querySelector('[data-testid="drawer-acp-perm-mode-ask"]').click();
              await sleep(40);
              setVal(input, 'Please edit config file');
              sendForm.requestSubmit();
              await sleep(320);
              drawer.querySelector('.acp-timeline-item[data-block-kind="permission"] .acp-perm-btn.is-once')?.click();
              await sleep(250);
              const pendingPermGone = !drawer.querySelector(
                '.acp-timeline-item[data-block-kind="permission"] .acp-perm-btn',
              );
              const processTriggers = drawer.querySelectorAll('.acp-process-group .acp-collapse-trigger');
              processTriggers[processTriggers.length - 1]?.click();
              await sleep(80);
              const permResolved = Boolean(
                pendingPermGone &&
                  drawer.querySelector(
                    '.acp-process-perm-row.is-allowed, .acp-timeline-item[data-block-kind="permission"] .acp-permission-box.is-resolved',
                  ),
              );

              return {
                timelineMode,
                canvasCardsBefore,
                updatedCwd,
                engineAfterSwitch: engineSel.value,
                modelCount: modelOptions.length,
                switchedModel: modelSel.value,
                permAttr: permAttrAfterReadOnly,
                sawCancelWhileRunning,
                sawQueueItem,
                queueText,
                historyTextAfterQueue,
                cancelBtnGoneAfterCancel,
                permResolved,
                canvasCardsAfter: document.querySelectorAll('.acp-session-card').length,
              };
            })()`);

            expect(firstPass.timelineMode).toBe('drawer');
            expect(firstPass.canvasCardsBefore).toBe(0);
            expect(firstPass.updatedCwd).toBe('/tmp/unified-drawer-repo');
            expect(firstPass.engineAfterSwitch).toBe('codex');
            expect(firstPass.modelCount).toBeGreaterThan(1);
            expect(firstPass.permAttr).toBe('read_only');
            expect(firstPass.sawCancelWhileRunning).toBe(true);
            expect(firstPass.sawQueueItem).toBe(true);
            expect(firstPass.queueText).toContain('Second queued turn');
            expect(firstPass.historyTextAfterQueue).toContain('Check drawer timeline health');
            expect(firstPass.historyTextAfterQueue).toContain('Second queued turn');
            expect(firstPass.cancelBtnGoneAfterCancel).toBe(true);
            expect(firstPass.permResolved).toBe(true);
            expect(firstPass.canvasCardsAfter).toBe(0);

            // Reload browser page and verify drawer history, cwd, engine, model survive, then reset via New Chat
            await page.reload({ waitAfterLoadMs: 700 });

            const reloadAndReset = await page.evalJson<{
              replayedHistory: string;
              persistedCwd: string | null;
              persistedEngine: string;
              emptyStateAfterNewChat: boolean;
              cwdPreservedAfterReset: string | null;
              canvasCardsAfterReset: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await sleep(120);
              const drawer = document.querySelector('.acp-drawer');
              const messages = drawer.querySelector('[data-testid="acp-drawer-messages"]');
              const replayedHistory = messages?.textContent ?? '';
              const persistedCwd =
                drawer.querySelector('[data-testid="acp-cwd-copy-btn"]')?.getAttribute('data-cwd') ?? null;
              const persistedEngine = drawer.querySelector('.agent-select')?.value ?? '';

              drawer.querySelector('[data-testid="acp-drawer-new-chat-btn"]').click();
              await sleep(100);
              const emptyStateAfterNewChat = Boolean(drawer.querySelector('.acp-empty-state'));
              const cwdPreservedAfterReset =
                drawer.querySelector('[data-testid="acp-cwd-copy-btn"]')?.getAttribute('data-cwd') ?? null;
              const canvasCardsAfterReset = document.querySelectorAll('.acp-session-card').length;

              return {
                replayedHistory,
                persistedCwd,
                persistedEngine,
                emptyStateAfterNewChat,
                cwdPreservedAfterReset,
                canvasCardsAfterReset,
              };
            })()`);

            expect(reloadAndReset.replayedHistory).toContain('Check drawer timeline health');
            expect(reloadAndReset.replayedHistory).toContain('Second queued turn');
            expect(reloadAndReset.persistedCwd).toBe('/tmp/unified-drawer-repo');
            expect(reloadAndReset.persistedEngine).toBe('codex');
            expect(reloadAndReset.emptyStateAfterNewChat).toBe(true);
            expect(reloadAndReset.cwdPreservedAfterReset).toBe('/tmp/unified-drawer-repo');
            expect(reloadAndReset.canvasCardsAfterReset).toBe(0);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
