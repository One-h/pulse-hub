import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer, type HeadlessPageSession } from '../helpers/headlessChrome';

async function pressEnter(page: HeadlessPageSession, opts: { shift?: boolean } = {}): Promise<void> {
  const modifiers = opts.shift ? 8 : 0;
  await page.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    modifiers,
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: '\r',
    unmodifiedText: '\r',
  });
  await page.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    modifiers,
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
}

async function typeText(page: HeadlessPageSession, text: string): Promise<void> {
  await page.cdp.send('Input.insertText', { text });
}

describe('L3: ACP Multiline Composer Shift+Enter, Auto-Resize, Scroll Isolation & IME Browser E2E (Issue #151)', () => {
  browserIt(
    'supports Shift+Enter multiline growth, capped internal wheel scroll without canvas pan, IME Enter guard, Enter submit reset, and Focus/Drawer/4-theme narrow compatibility',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Create an ACP session card
            const sessionId = await page.evalJson<string>(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const setInputVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              document.querySelector('.canvas-add-card-btn').click();
              await wait(80);
              setInputVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/multiline-demo');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await wait(160);
              const card = document.querySelector('.acp-session-card[data-session-id]');
              return card?.getAttribute('data-session-id') ?? '';
            })()`);

            expect(sessionId).toBeTruthy();

            // 2. Inspect initial single-line card textarea styles and alignment
            const initialMetrics = await page.evalJson<{
              tagName: string;
              rows: number;
              resize: string;
              overflowY: string;
              maxHeight: string;
              formAlignItems: string;
              inputHeight: number;
              sendHeight: number;
              bottomDiff: number;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const form = card.querySelector('.acp-composer-form');
              const sendBtn = card.querySelector('.acp-send-btn');
              textarea.focus();
              const cs = getComputedStyle(textarea);
              const formCs = getComputedStyle(form);
              const inRect = textarea.getBoundingClientRect();
              const btnRect = sendBtn.getBoundingClientRect();
              return {
                tagName: textarea.tagName,
                rows: textarea.rows,
                resize: cs.resize,
                overflowY: cs.overflowY,
                maxHeight: cs.maxHeight,
                formAlignItems: formCs.alignItems,
                inputHeight: inRect.height,
                sendHeight: btnRect.height,
                bottomDiff: Math.abs(inRect.bottom - btnRect.bottom),
              };
            })()`);

            expect(initialMetrics.tagName).toBe('TEXTAREA');
            expect(initialMetrics.rows).toBe(1);
            expect(initialMetrics.resize).toBe('none');
            expect(initialMetrics.overflowY).toBe('auto');
            expect(initialMetrics.maxHeight).toBe('120px');
            expect(['flex-end', 'end', 'flow-end']).toContain(initialMetrics.formAlignItems);
            expect(Math.abs(initialMetrics.inputHeight - initialMetrics.sendHeight)).toBeLessThanOrEqual(2);
            expect(initialMetrics.bottomDiff).toBeLessThanOrEqual(1);

            // 3. Shift+Enter inserts newlines and auto-grows textarea without submitting
            await typeText(page, '第一行任务目标');
            await pressEnter(page, { shift: true });
            await typeText(page, '第二行约束条件');
            await pressEnter(page, { shift: true });
            await typeText(page, '第三行验收标准');
            await sleep(80);

            const threeLineMetrics = await page.evalJson<{
              value: string;
              height: number;
              bottomDiff: number;
              userMsgCount: number;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const sendBtn = card.querySelector('.acp-send-btn');
              const inRect = textarea.getBoundingClientRect();
              const btnRect = sendBtn.getBoundingClientRect();
              return {
                value: textarea.value,
                height: inRect.height,
                bottomDiff: Math.abs(inRect.bottom - btnRect.bottom),
                userMsgCount: card.querySelectorAll('.acp-msg-user').length,
              };
            })()`);

            expect(threeLineMetrics.value).toBe('第一行任务目标\n第二行约束条件\n第三行验收标准');
            expect(threeLineMetrics.userMsgCount).toBe(0);
            expect(threeLineMetrics.height).toBeGreaterThan(initialMetrics.inputHeight + 20);
            expect(threeLineMetrics.height).toBeLessThanOrEqual(121);
            expect(threeLineMetrics.bottomDiff).toBeLessThanOrEqual(1);

            // 4. IME composition Enter (isComposing: true & keyCode: 229) must NOT submit
            const imeGuard = await page.evalJson<{
              valueAfterIme: string;
              userMsgCountAfterIme: number;
            }>(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              textarea.focus();
              const imeEv1 = new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                isComposing: true,
                bubbles: true,
                cancelable: true,
              });
              textarea.dispatchEvent(imeEv1);
              const imeEv2 = new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                keyCode: 229,
                bubbles: true,
                cancelable: true,
              });
              Object.defineProperty(imeEv2, 'keyCode', { value: 229 });
              textarea.dispatchEvent(imeEv2);
              await wait(80);
              return {
                valueAfterIme: textarea.value,
                userMsgCountAfterIme: card.querySelectorAll('.acp-msg-user').length,
              };
            })()`);

            expect(imeGuard.valueAfterIme).toBe('第一行任务目标\n第二行约束条件\n第三行验收标准');
            expect(imeGuard.userMsgCountAfterIme).toBe(0);

            // 5. Overflow past 120px card cap -> internal scroll does NOT pan underlying canvas
            for (let i = 4; i <= 11; i += 1) {
              await pressEnter(page, { shift: true });
              await typeText(page, `第 ${i} 行长文本内容用于测试多行内部滚动隔离`);
            }
            await sleep(80);

            const overflowBeforeWheel = await page.evalJson<{
              height: number;
              scrollHeight: number;
              clientHeight: number;
              centerX: number;
              centerY: number;
              stageTransform: string;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              textarea.scrollTop = 0;
              const rect = textarea.getBoundingClientRect();
              const stage = document.querySelector('.canvas-stage');
              return {
                height: rect.height,
                scrollHeight: textarea.scrollHeight,
                clientHeight: textarea.clientHeight,
                centerX: Math.round(rect.left + rect.width / 2),
                centerY: Math.round(rect.top + rect.height / 2),
                stageTransform: stage ? getComputedStyle(stage).transform : '',
              };
            })()`);

            expect(overflowBeforeWheel.height).toBeLessThanOrEqual(121);
            expect(overflowBeforeWheel.scrollHeight).toBeGreaterThan(overflowBeforeWheel.clientHeight + 20);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: overflowBeforeWheel.centerX,
              y: overflowBeforeWheel.centerY,
              deltaX: 0,
              deltaY: 90,
            });
            await sleep(120);

            const overflowAfterWheel = await page.evalJson<{
              scrollTop: number;
              stageTransform: string;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const stage = document.querySelector('.canvas-stage');
              return {
                scrollTop: textarea.scrollTop,
                stageTransform: stage ? getComputedStyle(stage).transform : '',
              };
            })()`);

            expect(overflowAfterWheel.scrollTop).toBeGreaterThan(0);
            expect(overflowAfterWheel.stageTransform).toBe(overflowBeforeWheel.stageTransform);

            // 6. Plain Enter submits multiline draft, resets textarea height to single line, and user bubble keeps line breaks
            await page.evalJson(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              setter.call(textarea, '第一行任务目标\\n第二行约束条件\\n第三行验收标准');
              textarea.dispatchEvent(new Event('input', { bubbles: true }));
              textarea.focus();
              return true;
            })()`);
            await sleep(50);
            await pressEnter(page, { shift: false });
            await sleep(480);

            const afterCardSubmit = await page.evalJson<{
              draftAfter: string;
              heightAfter: number;
              userBubbleText: string;
              userBubbleWhiteSpace: string;
              userBubbleHeight: number;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const bubbles = card.querySelectorAll('.acp-msg-user');
              const lastBubble = bubbles[bubbles.length - 1];
              return {
                draftAfter: textarea.value,
                heightAfter: textarea.getBoundingClientRect().height,
                userBubbleText: lastBubble?.textContent ?? '',
                userBubbleWhiteSpace: lastBubble ? getComputedStyle(lastBubble).whiteSpace : '',
                userBubbleHeight: lastBubble ? lastBubble.getBoundingClientRect().height : 0,
              };
            })()`);

            expect(afterCardSubmit.draftAfter).toBe('');
            expect(Math.abs(afterCardSubmit.heightAfter - initialMetrics.inputHeight)).toBeLessThanOrEqual(1);
            expect(afterCardSubmit.userBubbleText).toContain('第一行任务目标\n第二行约束条件\n第三行验收标准');
            expect(afterCardSubmit.userBubbleWhiteSpace).toBe('pre-wrap');
            expect(afterCardSubmit.userBubbleHeight).toBeGreaterThan(46);

            // 7. Focus Modal: maxHeight 180px, Shift+Enter grows beyond 120px up to 180px, Enter submits & resets
            const focusInit = await page.evalJson<{
              maxHeight: string;
              singleHeight: number;
              sendHeight: number;
            }>(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              card.querySelector('.acp-focus-btn').click();
              await wait(120);
              const modal = document.querySelector('.acp-focus-modal');
              const textarea = modal.querySelector('.acp-composer-input');
              const sendBtn = modal.querySelector('.acp-send-btn');
              textarea.focus();
              return {
                maxHeight: getComputedStyle(textarea).maxHeight,
                singleHeight: textarea.getBoundingClientRect().height,
                sendHeight: sendBtn.getBoundingClientRect().height,
              };
            })()`);

            expect(focusInit.maxHeight).toBe('180px');
            expect(Math.abs(focusInit.singleHeight - focusInit.sendHeight)).toBeLessThanOrEqual(2);

            await typeText(page, '专注视图第 1 行');
            for (let i = 2; i <= 12; i += 1) {
              await pressEnter(page, { shift: true });
              await typeText(page, `专注视图第 ${i} 行内容`);
            }
            await sleep(80);

            const focusExpanded = await page.evalJson<{
              height: number;
              scrollHeight: number;
              clientHeight: number;
              bottomDiff: number;
            }>(`(() => {
              const modal = document.querySelector('.acp-focus-modal');
              const textarea = modal.querySelector('.acp-composer-input');
              const sendBtn = modal.querySelector('.acp-send-btn');
              const inRect = textarea.getBoundingClientRect();
              const btnRect = sendBtn.getBoundingClientRect();
              return {
                height: inRect.height,
                scrollHeight: textarea.scrollHeight,
                clientHeight: textarea.clientHeight,
                bottomDiff: Math.abs(inRect.bottom - btnRect.bottom),
              };
            })()`);

            expect(focusExpanded.height).toBeGreaterThan(125);
            expect(focusExpanded.height).toBeLessThanOrEqual(181);
            expect(focusExpanded.scrollHeight).toBeGreaterThan(focusExpanded.clientHeight + 10);
            expect(focusExpanded.bottomDiff).toBeLessThanOrEqual(1);

            await pressEnter(page, { shift: false });
            await sleep(460);

            const focusAfterSubmit = await page.evalJson<{
              draftAfter: string;
              heightAfter: number;
              lastBubbleText: string;
            }>(`(() => {
              const modal = document.querySelector('.acp-focus-modal');
              const textarea = modal.querySelector('.acp-composer-input');
              const bubbles = modal.querySelectorAll('.acp-msg-user');
              const lastBubble = bubbles[bubbles.length - 1];
              const res = {
                draftAfter: textarea.value,
                heightAfter: textarea.getBoundingClientRect().height,
                lastBubbleText: lastBubble?.textContent ?? '',
              };
              modal.querySelector('button.ghost-btn').click();
              return res;
            })()`);

            expect(focusAfterSubmit.draftAfter).toBe('');
            expect(Math.abs(focusAfterSubmit.heightAfter - focusInit.singleHeight)).toBeLessThanOrEqual(1);
            expect(focusAfterSubmit.lastBubbleText).toContain('专注视图第 1 行\n专注视图第 2 行内容');

            // 8. Right Agent Drawer: maxHeight 180px, Shift+Enter grows, Enter submits & resets
            const drawerInit = await page.evalJson<{
              tagName: string;
              maxHeight: string;
              singleHeight: number;
            }>(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await wait(120);
              const drawer = document.querySelector('.acp-drawer');
              const textarea = drawer.querySelector('.acp-composer-input');
              textarea.focus();
              return {
                tagName: textarea.tagName,
                maxHeight: getComputedStyle(textarea).maxHeight,
                singleHeight: textarea.getBoundingClientRect().height,
              };
            })()`);

            expect(drawerInit.tagName).toBe('TEXTAREA');
            expect(drawerInit.maxHeight).toBe('180px');

            await typeText(page, '抽屉多行第 1 行');
            await pressEnter(page, { shift: true });
            await typeText(page, '抽屉多行第 2 行');
            await sleep(60);

            const drawerGrown = await page.evalJson<{ value: string; height: number }>(`(() => {
              const drawer = document.querySelector('.acp-drawer');
              const textarea = drawer.querySelector('.acp-composer-input');
              return {
                value: textarea.value,
                height: textarea.getBoundingClientRect().height,
              };
            })()`);

            expect(drawerGrown.value).toBe('抽屉多行第 1 行\n抽屉多行第 2 行');
            expect(drawerGrown.height).toBeGreaterThan(drawerInit.singleHeight + 10);

            await pressEnter(page, { shift: false });
            await sleep(460);

            const drawerSubmitted = await page.evalJson<{
              draftAfter: string;
              heightAfter: number;
              lastBubbleText: string;
            }>(`(() => {
              const drawer = document.querySelector('.acp-drawer');
              const textarea = drawer.querySelector('.acp-composer-input');
              const bubbles = drawer.querySelectorAll('.acp-msg-user');
              const lastBubble = bubbles[bubbles.length - 1];
              const res = {
                draftAfter: textarea.value,
                heightAfter: textarea.getBoundingClientRect().height,
                lastBubbleText: lastBubble?.textContent ?? '',
              };
              drawer.querySelector('.drawer-header .icon-btn:last-child').click();
              return res;
            })()`);

            expect(drawerSubmitted.draftAfter).toBe('');
            expect(Math.abs(drawerSubmitted.heightAfter - drawerInit.singleHeight)).toBeLessThanOrEqual(1);
            expect(drawerSubmitted.lastBubbleText).toContain('抽屉多行第 1 行\n抽屉多行第 2 行');

            // 9. Narrow / edge-adapted single-column layout across all 4 themes (no overflow/clipping)
            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 390,
              height: 760,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await sleep(140);

            const themeChecks = await page.evalJson<
              Array<{
                theme: string;
                sendInsideCard: boolean;
                textareaInsideCard: boolean;
                bubbleInsideCard: boolean;
                height: number;
              }>
            >(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const themes = ['obsidian', 'paper', 'slate', 'amber'];
              const results = [];
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const textarea = card.querySelector('.acp-composer-input');
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              setter.call(textarea, '窄卡多行输入第一行\\n第二行检查按钮贴底与无横向溢出');
              textarea.dispatchEvent(new Event('input', { bubbles: true }));
              await wait(60);

              for (const theme of themes) {
                document.documentElement.setAttribute('data-theme', theme);
                await wait(40);
                const cardRect = card.getBoundingClientRect();
                const inRect = textarea.getBoundingClientRect();
                const btnRect = card.querySelector('.acp-send-btn').getBoundingClientRect();
                const bubbleRect = card.querySelector('.acp-msg-user').getBoundingClientRect();
                results.push({
                  theme,
                  sendInsideCard: btnRect.right <= cardRect.right + 1 && btnRect.left >= cardRect.left,
                  textareaInsideCard: inRect.right <= cardRect.right + 1 && inRect.left >= cardRect.left,
                  bubbleInsideCard: bubbleRect.right <= cardRect.right + 1 && bubbleRect.left >= cardRect.left,
                  height: inRect.height,
                });
              }
              return results;
            })()`);

            expect(themeChecks).toHaveLength(4);
            for (const item of themeChecks) {
              expect(item.sendInsideCard).toBe(true);
              expect(item.textareaInsideCard).toBe(true);
              expect(item.bubbleInsideCard).toBe(true);
              expect(item.height).toBeGreaterThan(initialMetrics.inputHeight + 10);
            }

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    60_000,
  );
});
