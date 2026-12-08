import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

function parseTransform(transformStr: string): { x: number; y: number; scale: number } {
  const translateMatch = transformStr.match(/translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)/);
  const scaleMatch = transformStr.match(/scale\(([^)]+)\)/);
  return {
    x: translateMatch ? Number(translateMatch[1]) : NaN,
    y: translateMatch ? Number(translateMatch[2]) : NaN,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  };
}

describe('L2/L3: ACP Card Focus Release & Canvas Global Shortcuts Regression (Issue #252)', () => {
  browserIt(
    'releases stale focus on canvas/header/drag/select/Esc, allows Cmd+1..9 and Cmd+[/] from ACP controls, and preserves typing ! and Space',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

          // Seed a second canvas + an off-center Codex ACP card (has multiple models & thought levels)
          await page.evalJson(`(() => {
            window.localStorage.setItem(
              'pulse-hub:preview:canvases',
              JSON.stringify([
                { id: 'default', name: '默认画布', sortOrder: 0 },
                { id: 'canvas-work', name: '工作画布', sortOrder: 1 },
              ]),
            );
            window.localStorage.setItem(
              'pulse-hub:preview:acp-sessions',
              JSON.stringify([
                {
                  sessionId: 'acp-shortcuts-demo',
                  canvasId: 'default',
                  title: 'Codex Shortcuts Check',
                  engine: 'codex',
                  cwd: '/tmp/projects/shortcuts-demo',
                  archived: false,
                  x: 80,
                  y: 120,
                  w: 420,
                  h: 340,
                  visible: true,
                  zIndex: 4,
                  pinned: false,
                  status: 'idle',
                  timeline: [],
                  archivedAt: null,
                  createdAt: 1000,
                  updatedAt: 1000,
                },
              ]),
            );
            window.localStorage.removeItem('pulse-hub:preview:viewports-by-canvas');
            return true;
          })()`);

          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const ready = await page.waitFor<boolean>(
            `Boolean(
              document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] textarea.acp-composer-input') &&
              document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-model-select"]') &&
              document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-thought-level-select"]') &&
              document.querySelectorAll('.canvas-tab-group').length >= 2
            )`,
          );
          expect(ready).toBe(true);

          const dispatchClick = async (x: number, y: number, modifiers = 0) => {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x,
              y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
              modifiers,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x,
              y,
              button: 'left',
              buttons: 0,
              clickCount: 1,
              modifiers,
            });
            await sleep(80);
          };

          const dispatchDrag = async (startX: number, startY: number, dx: number, dy: number) => {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: startX,
              y: startY,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx / 2,
              y: startY + dy / 2,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx,
              y: startY + dy,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: startX + dx,
              y: startY + dy,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(80);
          };

          const dispatchKey = async (params: {
            key: string;
            code: string;
            vk: number;
            modifiers?: number;
            text?: string;
            holdMs?: number;
          }) => {
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: params.key,
              code: params.code,
              windowsVirtualKeyCode: params.vk,
              nativeVirtualKeyCode: params.vk,
              modifiers: params.modifiers ?? 0,
              ...(params.text ? { text: params.text, unmodifiedText: params.text } : {}),
            });
            if (params.holdMs) {
              await sleep(params.holdMs);
            }
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: params.key,
              code: params.code,
              windowsVirtualKeyCode: params.vk,
              nativeVirtualKeyCode: params.vk,
              modifiers: params.modifiers ?? 0,
            });
            await sleep(60);
          };

          const getState = () =>
            page.evalJson<{
              activeTag: string;
              activeClass: string;
              activeCanvasName: string;
              canvasMode: string | null;
              stageTransform: string;
              cardSelected: boolean;
              cardLeft: number;
              cardTop: number;
              textareaValue: string;
              emptyPt: { x: number; y: number } | null;
              textareaPt: { x: number; y: number } | null;
              headerPt: { x: number; y: number } | null;
              resizeHandlePt: { x: number; y: number } | null;
              timelinePt: { x: number; y: number } | null;
            }>(`(() => {
              const root = document.querySelector('.hybrid-canvas-root');
              const stage = document.querySelector('.hybrid-canvas-stage');
              const card = document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"]');
              const textarea = card?.querySelector('textarea.acp-composer-input');
              const header = card?.querySelector('.acp-card-header');
              const resizeHandle = card?.querySelector('.widget-resize-handle');
              const timeline = card?.querySelector('.acp-timeline-scroll');
              const activeTab = document.querySelector('.canvas-tab-group.active .canvas-tab-label');

              const blockedRects = Array.from(
                document.querySelectorAll('.widget-frame, .hud-dock, .bottom-dock'),
              ).map((el) => el.getBoundingClientRect());
              let emptyPt = null;
              for (let y = 120; y <= 640 && !emptyPt; y += 20) {
                for (let x = 60; x <= 1220 && !emptyPt; x += 20) {
                  const hits = blockedRects.some(
                    (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                  );
                  if (!hits && document.elementFromPoint(x, y) === root) {
                    emptyPt = { x, y };
                  }
                }
              }

              const taRect = textarea?.getBoundingClientRect();
              const hdRect = header?.getBoundingClientRect();
              const rhRect = resizeHandle?.getBoundingClientRect();
              const tlRect = timeline?.getBoundingClientRect();
              const activeEl = document.activeElement;
              return {
                activeTag: activeEl?.tagName ?? '',
                activeClass: activeEl instanceof HTMLElement ? activeEl.className : '',
                activeCanvasName: activeTab?.textContent?.trim() ?? '',
                canvasMode: root?.getAttribute('data-canvas-mode') ?? null,
                stageTransform: stage?.style.transform ?? '',
                cardSelected: card?.getAttribute('data-selected') === 'true',
                cardLeft: card ? parseFloat(card.style.left || '0') : 0,
                cardTop: card ? parseFloat(card.style.top || '0') : 0,
                textareaValue: textarea ? textarea.value : '',
                emptyPt,
                textareaPt: taRect ? { x: taRect.left + taRect.width / 2, y: taRect.top + taRect.height / 2 } : null,
                headerPt: hdRect ? { x: hdRect.left + 40, y: hdRect.top + hdRect.height / 2 } : null,
                resizeHandlePt: rhRect ? { x: rhRect.left + rhRect.width / 2, y: rhRect.top + rhRect.height / 2 } : null,
                timelinePt: tlRect ? { x: tlRect.left + 8, y: tlRect.top + 8 } : null,
              };
            })()`);

          const initial = await getState();
          expect(initial.emptyPt).not.toBeNull();
          expect(initial.textareaPt).not.toBeNull();
          expect(initial.headerPt).not.toBeNull();

          // Pan canvas away from fitted origin so Shift+1 fit-to-view produces a clear transform delta
          await dispatchDrag(initial.emptyPt!.x, initial.emptyPt!.y, 140, 90);
          const panned = await getState();
          const pannedT = parseTransform(panned.stageTransform);
          expect(Math.abs(pannedT.x)).toBeGreaterThan(80);

          // 1. Focus ACP textarea and verify typing `!` (Shift+1) and Space work normally without triggering canvas shortcuts
          await dispatchClick(panned.textareaPt!.x, panned.textareaPt!.y);
          const focusedTa = await getState();
          expect(focusedTa.activeTag).toBe('TEXTAREA');

          await page.cdp.send('Input.insertText', { text: 'Hello' });
          await dispatchKey({ key: ' ', code: 'Space', vk: 32, text: ' ' });
          await page.cdp.send('Input.insertText', { text: 'World' });
          await dispatchKey({ key: '!', code: 'Digit1', vk: 49, modifiers: 8, text: '!' });
          await sleep(80);

          const whileTyping = await getState();
          expect(whileTyping.textareaValue).toBe('Hello World!');
          expect(whileTyping.canvasMode).toBe('default');
          expect(parseTransform(whileTyping.stageTransform).x).toBeCloseTo(pannedT.x, 1);

          // Send prompt via Enter (textarea stays focused, reproducing the real post-send state)
          await dispatchKey({ key: 'Enter', code: 'Enter', vk: 13 });
          await sleep(100);
          const afterSend = await getState();
          expect(afterSend.textareaValue).toBe('');
          expect(afterSend.activeTag).toBe('TEXTAREA');

          // 2. Click empty canvas background -> stale textarea focus blurs immediately; Space & Shift+1 work!
          await dispatchClick(afterSend.emptyPt!.x, afterSend.emptyPt!.y);
          const afterEmptyClick = await getState();
          expect(afterEmptyClick.activeTag).not.toBe('TEXTAREA');

          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(50);
          expect((await getState()).canvasMode).toBe('space-pan');
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(50);
          expect((await getState()).canvasMode).toBe('default');

          // Shift+1 fits viewport back
          await dispatchKey({ key: '!', code: 'Digit1', vk: 49, modifiers: 8 });
          await sleep(280);
          const afterFit = await getState();
          expect(parseTransform(afterFit.stageTransform).x).not.toBeCloseTo(pannedT.x, 0);

          // 3. Focus textarea, then drag ACP card header -> blurs textarea, moves & selects card, Esc clears selection
          await dispatchClick(afterFit.textareaPt!.x, afterFit.textareaPt!.y);
          expect((await getState()).activeTag).toBe('TEXTAREA');

          const beforeHeaderDrag = await getState();
          await dispatchDrag(beforeHeaderDrag.headerPt!.x, beforeHeaderDrag.headerPt!.y, 40, 20);
          const afterHeaderDrag = await getState();
          expect(afterHeaderDrag.activeTag).not.toBe('TEXTAREA');
          expect(afterHeaderDrag.cardLeft).not.toBe(beforeHeaderDrag.cardLeft);
          expect(afterHeaderDrag.cardSelected).toBe(true);

          // Resize handle drag while textarea focused also blurs textarea
          await dispatchClick(afterHeaderDrag.textareaPt!.x, afterHeaderDrag.textareaPt!.y);
          expect((await getState()).activeTag).toBe('TEXTAREA');
          const beforeResize = await getState();
          expect(beforeResize.resizeHandlePt).not.toBeNull();
          await dispatchDrag(beforeResize.resizeHandlePt!.x, beforeResize.resizeHandlePt!.y, 20, 20);
          const afterResize = await getState();
          expect(afterResize.activeTag).not.toBe('TEXTAREA');

          // Shift+click on card timeline area while textarea focused blurs textarea and toggles selection
          await dispatchClick(afterResize.textareaPt!.x, afterResize.textareaPt!.y);
          expect((await getState()).activeTag).toBe('TEXTAREA');
          expect(afterResize.timelinePt).not.toBeNull();
          await dispatchClick(afterResize.timelinePt!.x, afterResize.timelinePt!.y, 8);
          const afterShiftDeselect = await getState();
          expect(afterShiftDeselect.activeTag).not.toBe('TEXTAREA');
          expect(afterShiftDeselect.cardSelected).toBe(false);
          // Shift+click again to re-select card for the 2-step Esc test below
          await dispatchClick(afterShiftDeselect.timelinePt!.x, afterShiftDeselect.timelinePt!.y, 8);
          expect((await getState()).cardSelected).toBe(true);

          // 4. Keep card selected, focus textarea, press Esc #1 -> blurs textarea ONLY (keeps card selected);
          //    press Esc #2 -> clears card selection
          await dispatchClick(afterShiftDeselect.textareaPt!.x, afterShiftDeselect.textareaPt!.y);
          const selectedAndFocused = await getState();
          expect(selectedAndFocused.activeTag).toBe('TEXTAREA');
          expect(selectedAndFocused.cardSelected).toBe(true);

          await dispatchKey({ key: 'Escape', code: 'Escape', vk: 27 });
          const afterFirstEsc = await getState();
          expect(afterFirstEsc.activeTag).not.toBe('TEXTAREA');
          expect(afterFirstEsc.cardSelected).toBe(true);

          await dispatchKey({ key: 'Escape', code: 'Escape', vk: 27 });
          const afterSecondEsc = await getState();
          expect(afterSecondEsc.cardSelected).toBe(false);

          // 5. Switch model & thought level <select> -> auto-blurs immediately without clicking blank canvas
          const modelBlurCheck = await page.evalJson<{
            changed: boolean;
            activeTagAfterChange: string;
          }>(`(() => {
            const select = document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-model-select"]');
            if (!select || select.options.length < 2) return { changed: false, activeTagAfterChange: '' };
            select.focus();
            const nextVal = select.options[1].value;
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
            setter.call(select, nextVal);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return { changed: select.value === nextVal, activeTagAfterChange: document.activeElement?.tagName ?? '' };
          })()`);
          expect(modelBlurCheck.changed).toBe(true);
          expect(modelBlurCheck.activeTagAfterChange).not.toBe('SELECT');

          // Space works immediately without clicking blank canvas
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(50);
          expect((await getState()).canvasMode).toBe('space-pan');
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(50);

          const thoughtBlurCheck = await page.evalJson<{
            changed: boolean;
            activeTagAfterChange: string;
          }>(`(() => {
            const select = document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-thought-level-select"]');
            if (!select || select.options.length < 2) return { changed: false, activeTagAfterChange: '' };
            select.focus();
            const nextVal = Array.from(select.options).find((o) => o.value !== select.value)?.value ?? '';
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
            setter.call(select, nextVal);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return { changed: select.value === nextVal, activeTagAfterChange: document.activeElement?.tagName ?? '' };
          })()`);
          expect(thoughtBlurCheck.changed).toBe(true);
          expect(thoughtBlurCheck.activeTagAfterChange).not.toBe('SELECT');

          // Esc also blurs focused <select> when opened/focused via keyboard without changing value
          await page.evalJson(`(() => {
            const select = document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-model-select"]');
            select?.focus();
            return document.activeElement?.tagName ?? '';
          })()`);
          expect((await getState()).activeTag).toBe('SELECT');
          await dispatchKey({ key: 'Escape', code: 'Escape', vk: 27 });
          expect((await getState()).activeTag).not.toBe('SELECT');

          // 6. Cmd/Ctrl+1..9 and Cmd/Ctrl+[/] switch canvases directly while ACP textarea or select is focused, and blur stale focus
          const beforeSwitch = await getState();
          await dispatchClick(beforeSwitch.textareaPt!.x, beforeSwitch.textareaPt!.y);
          expect((await getState()).activeTag).toBe('TEXTAREA');

          // Meta+2 (modifiers: 4 -> Cmd+2) -> switch to canvas 2 ('工作画布')
          await dispatchKey({ key: '2', code: 'Digit2', vk: 50, modifiers: 4 });
          await sleep(120);
          const onCanvas2 = await getState();
          expect(onCanvas2.activeCanvasName).toBe('工作画布');
          expect(onCanvas2.activeTag).not.toBe('TEXTAREA');

          // Meta+[ (modifiers: 4 -> Cmd+[) -> step back to canvas 1
          await dispatchKey({ key: '[', code: 'BracketLeft', vk: 219, modifiers: 4 });
          await sleep(120);
          const backOnCanvas1 = await getState();
          expect(backOnCanvas1.activeCanvasName).not.toBe('工作画布');

          // Focus <select> on canvas 1, press Ctrl+] (modifiers: 2) -> switches to canvas 2 and blurs select
          await page.evalJson(`(() => {
            const select = document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] [data-testid="acp-model-select"]');
            select?.focus();
          })()`);
          expect((await getState()).activeTag).toBe('SELECT');
          await dispatchKey({ key: ']', code: 'BracketRight', vk: 221, modifiers: 2 });
          await sleep(120);
          const onCanvas2FromSelect = await getState();
          expect(onCanvas2FromSelect.activeCanvasName).toBe('工作画布');
          expect(onCanvas2FromSelect.activeTag).not.toBe('SELECT');

          // Switch back to canvas 1 via Ctrl+1 and confirm modal form still blocks Cmd/Ctrl+2
          await dispatchKey({ key: '1', code: 'Digit1', vk: 49, modifiers: 2 });
          await sleep(120);
          const canvas1Name = (await getState()).activeCanvasName;
          expect(canvas1Name).not.toBe('工作画布');

          // Open ACP Focus Modal (a .modal-backdrop dialog), focus its textarea, press Ctrl+2 -> must NOT switch canvas
          await page.evalJson(
            `document.querySelector('.acp-session-card[data-session-id="acp-shortcuts-demo"] .acp-focus-btn')?.click()`,
          );
          const focusModalReady = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.modal-backdrop .acp-focus-modal textarea.acp-composer-input'))`,
          );
          expect(focusModalReady).toBe(true);
          await page.evalJson(
            `document.querySelector('.modal-backdrop .acp-focus-modal textarea.acp-composer-input')?.focus()`,
          );
          await dispatchKey({ key: '2', code: 'Digit2', vk: 50, modifiers: 2 });
          await sleep(100);
          expect((await getState()).activeCanvasName).toBe(canvas1Name);

          // Escape closes Focus Modal cleanly
          await dispatchKey({ key: 'Escape', code: 'Escape', vk: 27 });
          await sleep(100);
          const modalClosed = await page.evalJson<boolean>(
            `document.querySelector('.acp-focus-modal') === null`,
          );
          expect(modalClosed).toBe(true);

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
