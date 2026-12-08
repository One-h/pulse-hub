import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3 Real Browser: ACP Force-Send Queued Prompt (Issue #265)', () => {
  browserIt(
    'shows force-send button while running across card, focus modal, and drawer; interrupts current turn and preserves remaining queue',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 500 });
          await page.evalJson(`(() => {
            window.localStorage.setItem('pulse-hub:locale', 'zh-CN');
            return true;
          })()`);
          await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 600 });

          // 1. Create an ACP session card via Add Card popover
          const cardSessionId = await page.evalJson<string>(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const setVal = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            document.querySelector('.canvas-add-card-btn').click();
            await sleep(100);
            const cwdInput = document.querySelector(
              '[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]',
            );
            if (cwdInput) {
              setVal(cwdInput, '/tmp/projects/pulse-hub');
            }
            document.querySelector('.add-card-acp-section button[type="submit"]').click();
            await sleep(220);
            const card = document.querySelector('.acp-session-card[data-session-id]');
            return card ? card.getAttribute('data-session-id') : '';
          })()`);

          expect(cardSessionId).toBeTruthy();

          // 2. Card mode: simulate running turn + queue 2 prompts, verify force-send button, click #2, verify interruption & preservation of #1
          await page.evalJson(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const sid = ${JSON.stringify(cardSessionId)};
            const card = document.querySelector('[data-session-id="' + sid + '"]');
            const setInput = (el, val) => {
              const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: sid, kind: 'userPrompt', text: '长耗时任务：扫描全仓依赖树' },
                { sessionId: sid, kind: 'thoughtChunk', text: '正在逐个检查工作区模块依赖关系…' },
                { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-long-1', title: '扫描全仓依赖树', status: 'in_progress', toolKind: 'execute' },
              ],
            }));
            await sleep(80);
            const input = card.querySelector('.acp-composer-input');
            const form = card.querySelector('.acp-composer-form');
            setInput(input, '排队任务一：补充性能指标汇总');
            form.requestSubmit();
            await sleep(40);
            setInput(input, '紧急插队：立即修复线上构建脚本');
            form.requestSubmit();
            await sleep(80);
            return true;
          })()`);

          const cardFlow = await page.evalJson<{
            forceBtnCount: number;
            playBtnCountWhileRunning: number;
            forceBtnTitle: string;
            forceBeforeRemove: boolean;
            afterForceTimelineText: string;
            remainingQueueImmediatelyAfterForce: string[];
          }>(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const sid = ${JSON.stringify(cardSessionId)};
            const card = document.querySelector('[data-session-id="' + sid + '"]');

            const queueItems = Array.from(card.querySelectorAll('[data-testid="acp-queue-item"]'));
            const forceBtns = Array.from(card.querySelectorAll('[data-testid="acp-queue-force-run"]'));
            const playBtns = Array.from(card.querySelectorAll('[data-testid="acp-queue-run"]'));
            const secondRow = queueItems[1];
            const secondForceBtn = secondRow?.querySelector('[data-testid="acp-queue-force-run"]');
            const secondRemoveBtn = secondRow?.querySelector('.acp-queue-remove');
            const forceBeforeRemove = Boolean(
              secondForceBtn &&
              secondRemoveBtn &&
              (secondForceBtn.compareDocumentPosition(secondRemoveBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
            );

            // Rapid double-click on #2 force-send button to verify idempotency
            secondForceBtn.click();
            secondForceBtn.click();
            await sleep(90);

            const afterForceTimelineText = card.querySelector('.acp-timeline-scroll')?.textContent ?? '';
            const remainingQueueImmediatelyAfterForce = Array.from(
              card.querySelectorAll('[data-testid="acp-queue-item"] .acp-queue-text'),
            ).map((el) => el.textContent ?? '');

            return {
              forceBtnCount: forceBtns.length,
              playBtnCountWhileRunning: playBtns.length,
              forceBtnTitle: secondForceBtn?.getAttribute('title') ?? '',
              forceBeforeRemove,
              afterForceTimelineText,
              remainingQueueImmediatelyAfterForce,
            };
          })()`);

          const cardFinal = await page.evalJson<{
            finalStatus: string | null;
            finalTimelineText: string;
            finalQueueCount: number;
          }>(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const sid = ${JSON.stringify(cardSessionId)};
            const card = document.querySelector('[data-session-id="' + sid + '"]');
            await sleep(950);
            return {
              finalStatus: card.getAttribute('data-acp-status'),
              finalTimelineText: card.querySelector('.acp-timeline-scroll')?.textContent ?? '',
              finalQueueCount: card.querySelectorAll('[data-testid="acp-queue-item"]').length,
            };
          })()`);

          expect(cardFlow.forceBtnCount).toBe(2);
          expect(cardFlow.playBtnCountWhileRunning).toBe(0);
          expect(cardFlow.forceBtnTitle).toContain('打断当前执行');
          expect(cardFlow.forceBeforeRemove).toBe(true);
          expect(cardFlow.afterForceTimelineText).toContain('紧急插队：立即修复线上构建脚本');
          expect(cardFlow.remainingQueueImmediatelyAfterForce).toEqual([
            '排队任务一：补充性能指标汇总',
          ]);
          expect(cardFinal.finalStatus).toBe('done');
          expect(cardFinal.finalQueueCount).toBe(0);
          expect(cardFinal.finalTimelineText).toContain('排队任务一：补充性能指标汇总');
          const idxUrgent = cardFinal.finalTimelineText.indexOf('紧急插队：立即修复线上构建脚本');
          const idxFirst = cardFinal.finalTimelineText.indexOf('排队任务一：补充性能指标汇总');
          expect(idxUrgent).toBeGreaterThan(-1);
          expect(idxFirst).toBeGreaterThan(idxUrgent);
          expect(
            cardFinal.finalTimelineText.split('紧急插队：立即修复线上构建脚本').length - 1,
          ).toBe(1);

          // 3. Focus Modal mode: open focus modal, inject running turn + queued item, verify force-send works
          await page.evalJson(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const sid = ${JSON.stringify(cardSessionId)};
            const card = document.querySelector('[data-session-id="' + sid + '"]');
            card.querySelector('.acp-focus-btn').click();
            await sleep(80);
            const modal = document.querySelector('.acp-focus-modal');
            const setInput = (el, val) => {
              const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };

            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: sid, kind: 'userPrompt', text: '专注模式长任务' },
                { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-focus-long', title: '执行回归套件', status: 'in_progress', toolKind: 'execute' },
              ],
            }));
            await sleep(50);

            const input = modal.querySelector('.acp-composer-input');
            const form = modal.querySelector('.acp-composer-form');
            setInput(input, '专注模式插队指令');
            form.requestSubmit();
            await sleep(60);
            return true;
          })()`);

          const focusFlow = await page.evalJson<{
            modalOpen: boolean;
            sawForceBtn: boolean;
            forcedPromptSent: boolean;
            finalModalStatus: string;
          }>(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const modal = document.querySelector('.acp-focus-modal');
            const forceBtn = modal.querySelector('[data-testid="acp-queue-force-run"]');
            const sawForceBtn = Boolean(forceBtn);
            forceBtn?.click();
            await sleep(460);

            const text = modal.querySelector('.acp-timeline-scroll')?.textContent ?? '';
            const statusText = modal.querySelector('.acp-status-pill')?.textContent ?? '';
            modal.querySelector('button.ghost-btn')?.click();
            await sleep(60);

            return {
              modalOpen: Boolean(modal),
              sawForceBtn,
              forcedPromptSent: text.includes('专注模式插队指令'),
              finalModalStatus: statusText,
            };
          })()`);

          expect(focusFlow.modalOpen).toBe(true);
          expect(focusFlow.sawForceBtn).toBe(true);
          expect(focusFlow.forcedPromptSent).toBe(true);

          // 4. Right Drawer mode: open AcpDrawer, verify force-send button while running + idle ▶ after cancel
          const drawerFlow = await page.evalJson<{
            drawerOpen: boolean;
            sawForceBtn: boolean;
            forcedSentInDrawer: boolean;
            sawPlayBtnAfterNormalCancel: boolean;
            sawForceBtnAfterNormalCancel: boolean;
          }>(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-agent-trigger"]').click();
            await sleep(100);
            const drawer = document.querySelector('.acp-drawer');
            const sid = 'acp-drawer';
            const setInput = (el, val) => {
              const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };

            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: sid, kind: 'userPrompt', text: '抽屉长任务' },
                { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-drawer-long', title: '整理画布卡片', status: 'in_progress', toolKind: 'read' },
              ],
            }));
            await sleep(50);

            const input = drawer.querySelector('.acp-composer-input');
            const form = drawer.querySelector('.acp-composer-form');
            setInput(input, '抽屉插队：先检查告警规则');
            form.requestSubmit();
            await sleep(50);

            const forceBtn = drawer.querySelector('[data-testid="acp-queue-force-run"]');
            const sawForceBtn = Boolean(forceBtn);
            forceBtn?.click();
            await sleep(460);

            const forcedSentInDrawer = (drawer.querySelector('.acp-messages')?.textContent ?? '').includes(
              '抽屉插队：先检查告警规则',
            );

            // Now verify normal Cancel leaves queued item with ▶ (not force-run)
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: sid, kind: 'userPrompt', text: '将被普通取消的任务' },
                { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-drawer-cancel', title: '等待取消', status: 'in_progress', toolKind: 'execute' },
              ],
            }));
            await sleep(40);
            setInput(input, '取消后留在队列的消息');
            form.requestSubmit();
            await sleep(40);
            drawer.querySelector('.acp-cancel-btn')?.click();
            await sleep(80);

            return {
              drawerOpen: Boolean(drawer),
              sawForceBtn,
              forcedSentInDrawer,
              sawPlayBtnAfterNormalCancel: Boolean(drawer.querySelector('[data-testid="acp-queue-run"]')),
              sawForceBtnAfterNormalCancel: Boolean(drawer.querySelector('[data-testid="acp-queue-force-run"]')),
            };
          })()`);

          expect(drawerFlow.drawerOpen).toBe(true);
          expect(drawerFlow.sawForceBtn).toBe(true);
          expect(drawerFlow.forcedSentInDrawer).toBe(true);
          expect(drawerFlow.sawPlayBtnAfterNormalCancel).toBe(true);
          expect(drawerFlow.sawForceBtnAfterNormalCancel).toBe(false);

          expect(page.errors).toEqual([]);
        }, { viewport: { width: 1360, height: 860 } });
      });
    },
    30_000,
  );
});
