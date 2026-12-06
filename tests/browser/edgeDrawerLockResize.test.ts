import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Real Browser Edge-Drawer Lock, Inward Resize & Restore Regression', () => {
  browserIt(
    'locks drag regions in edge preview, resizes inward handles with clamping, and restores standard mode cleanly',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl);
          await page.waitFor(
            `Boolean(document.querySelector('.app-shell') && document.querySelector('.hud-dock'))`,
          );
          await sleep(400);

          const initialCheck = await page.evalJson<{
            edgeMode: string | null;
            hudDrag: string | null;
            handleCount: number;
          }>(`(() => ({
            edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
            hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
            handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
          }))()`);
          expect(initialCheck).toEqual({
            edgeMode: 'standard',
            hudDrag: 'deep',
            handleCount: 0,
          });

          // Open Settings -> Desktop (托盘与快捷键) tab -> summon Left edge preview
          await page.evalJson(`(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('设置'));
            btn?.click();
          })()`);
          await sleep(250);
          await page.evalJson(`(() => {
            const tab = Array.from(document.querySelectorAll('[role="tab"]')).find(t => t.textContent?.includes('托盘与快捷键'));
            tab?.click();
          })()`);
          await sleep(250);
          await page.evalJson(`(() => {
            const slotBtn = document.querySelector('[data-edge-slot="left"] .edge-test-btn');
            slotBtn?.click();
          })()`);
          await sleep(350);

          const leftState = await page.evalJson<{
            edgeMode: string | null;
            hudDrag: string | null;
            hudLeftDrag: string | null;
            handleCount: number;
            inwardSide: string | null;
            cursor: string;
            badgeTitle: string | null;
            handleRect: { left: number; right: number; top: number; bottom: number; width: number };
          }>(`(() => {
            const handle = document.querySelector('[data-testid="edge-drawer-resize-handle"]');
            const rect = handle.getBoundingClientRect();
            return {
              edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
              hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
              hudLeftDrag: document.querySelector('.hud-left')?.getAttribute('data-tauri-drag-region') ?? null,
              handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
              inwardSide: handle.getAttribute('data-inward-side'),
              cursor: getComputedStyle(handle).cursor,
              badgeTitle: document.querySelector('[data-testid="edge-adapted-badge"]')?.getAttribute('title') ?? null,
              handleRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width },
            };
          })()`);

          expect(leftState.edgeMode).toBe('left');
          expect(leftState.hudDrag).toBe('false');
          expect(leftState.hudLeftDrag).toBe('false');
          expect(leftState.handleCount).toBe(1);
          expect(leftState.inwardSide).toBe('right');
          expect(leftState.cursor).toBe('col-resize');
          expect(leftState.badgeTitle).toContain('⌘/Ctrl + 滚轮');
          expect(leftState.handleRect.right).toBe(1280);
          expect(leftState.handleRect.top).toBe(0);
          expect(leftState.handleRect.bottom).toBe(800);

          // Drag the inward right handle using real CDP mouse events and verify persistence + clamping
          const dragStartX = Math.round(leftState.handleRect.left + leftState.handleRect.width / 2);
          const dragStartY = 400;
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: dragStartX,
            y: dragStartY,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: dragStartX + 200,
            y: dragStartY,
            button: 'left',
            buttons: 1,
          });
          await sleep(80);

          const duringDrag = await page.evalJson<{
            resizingClass: boolean;
            bodyLocked: boolean;
            readout: string | null;
          }>(`(() => ({
            resizingClass: document.querySelector('[data-testid="edge-drawer-resize-handle"]')?.classList.contains('is-resizing') ?? false,
            bodyLocked: document.body.classList.contains('ph-edge-resizing-x'),
            readout: document.querySelector('.edge-resize-readout')?.textContent ?? null,
          }))()`);
          expect(duringDrag.resizingClass).toBe(true);
          expect(duringDrag.bodyLocked).toBe(true);
          expect(duringDrag.readout).toBe('46%');

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: dragStartX + 200,
            y: dragStartY,
            button: 'left',
            clickCount: 1,
          });
          await sleep(150);

          const afterDrag = await page.evalJson<{
            bodyLocked: boolean;
            persistedSizePercent: number | null;
          }>(`(() => {
            const raw = localStorage.getItem('pulse-hub:desktop-settings-preview');
            const parsed = raw ? JSON.parse(raw) : null;
            return {
              bodyLocked: document.body.classList.contains('ph-edge-resizing-x'),
              persistedSizePercent: parsed?.edgeSummon?.left?.sizePercent ?? null,
            };
          })()`);
          expect(afterDrag.bodyLocked).toBe(false);
          expect(afterDrag.persistedSizePercent).toBe(46);

          // Click 恢复 to return to standard floating mode
          await page.evalJson(`(() => {
            document.querySelector('.hud-status-pill')?.click();
          })()`);
          await sleep(250);

          const restoredState = await page.evalJson<{
            edgeMode: string | null;
            hudDrag: string | null;
            handleCount: number;
          }>(`(() => ({
            edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
            hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
            handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
          }))()`);
          expect(restoredState).toEqual({
            edgeMode: 'standard',
            hudDrag: 'deep',
            handleCount: 0,
          });

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
