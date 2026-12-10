import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: ACP Auto-Layout, Per-Canvas Viewport Persistence & Fit to View Browser E2E', () => {
  browserIt(
    'fits negative-coordinate ACP & widget cards into view, persists per-canvas viewports across switch & reload, and includes unpinned ACP cards in auto-layout while keeping pinned fixed',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            // 1. Seed active offscreen negative-coord ACP card, pinned ACP card, and archived ACP card
            await page.evalJson(`(() => {
              const records = [
                {
                  sessionId: 'acp-offscreen',
                  canvasId: 'default',
                  title: 'Offscreen ACP Session',
                  engine: 'codex',
                  cwd: '/tmp/workspace/offscreen',
                  archived: false,
                  x: -420,
                  y: -1020,
                  w: 360,
                  h: 280,
                  visible: true,
                  zIndex: 4,
                  pinned: false,
                  status: 'idle',
                  timeline: [],
                  archivedAt: null,
                  createdAt: 1000,
                  updatedAt: 1000
                },
                {
                  sessionId: 'acp-pinned',
                  canvasId: 'default',
                  title: 'Pinned ACP Session',
                  engine: 'claude',
                  cwd: '/tmp/workspace/pinned',
                  archived: false,
                  x: 24,
                  y: 74,
                  w: 340,
                  h: 240,
                  visible: true,
                  zIndex: 8,
                  pinned: true,
                  status: 'idle',
                  timeline: [],
                  archivedAt: null,
                  createdAt: 1001,
                  updatedAt: 1001
                },
                {
                  sessionId: 'acp-archived',
                  canvasId: 'default',
                  title: 'Archived ACP Session',
                  engine: 'agy',
                  cwd: '/tmp/workspace/archived',
                  archived: true,
                  x: 2200,
                  y: 1600,
                  w: 360,
                  h: 280,
                  visible: false,
                  zIndex: 1,
                  pinned: false,
                  status: 'idle',
                  timeline: [],
                  archivedAt: 2000,
                  createdAt: 1002,
                  updatedAt: 2000
                }
              ];
              window.localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(records));
              window.localStorage.removeItem('pulse-hub:preview:viewports-by-canvas');
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
            const parseTransform = (transform: string) => {
              const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0px\)\s*scale\(([-\d.]+)\)/.exec(
                transform,
              );
              if (!m) {
                throw new Error(`Unexpected transform string: ${transform}`);
              }
              return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
            };

            const getSnapshot = () =>
              page.evalJson<{
                stageTransform: string;
                stageClassName: string;
                zoomText: string;
                winW: number;
                winH: number;
                stageWidgets: Array<{
                  id: string;
                  x: number;
                  y: number;
                  left: number;
                  top: number;
                  right: number;
                  bottom: number;
                }>;
                stageAcps: Array<{
                  id: string;
                  x: number;
                  y: number;
                  left: number;
                  top: number;
                  right: number;
                  bottom: number;
                }>;
                pinnedAcps: Array<{
                  id: string;
                  styleLeft: number;
                  styleTop: number;
                }>;
                tabCount: number;
                activeTabIndex: number;
              }>(`(() => {
                const stage = document.querySelector('.hybrid-canvas-stage');
                const zoomText = document.querySelector('.zoom-readout-btn')?.textContent?.trim() ?? '';
                const stageWidgets = Array.from(
                  document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]'),
                ).map((el) => {
                  const r = el.getBoundingClientRect();
                  return {
                    id: el.getAttribute('data-widget-id') || '',
                    x: parseFloat(el.style.left || '0'),
                    y: parseFloat(el.style.top || '0'),
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                  };
                });
                const stageAcps = Array.from(
                  document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]'),
                ).map((el) => {
                  const r = el.getBoundingClientRect();
                  return {
                    id: el.getAttribute('data-session-id') || '',
                    x: parseFloat(el.style.left || '0'),
                    y: parseFloat(el.style.top || '0'),
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                  };
                });
                const pinnedAcps = Array.from(
                  document.querySelectorAll('.pinned-cards-layer .acp-session-card[data-session-id]'),
                ).map((el) => ({
                  id: el.getAttribute('data-session-id') || '',
                  styleLeft: parseFloat(el.style.left || '0'),
                  styleTop: parseFloat(el.style.top || '0'),
                }));
                const tabs = Array.from(document.querySelectorAll('[role="tab"].canvas-tab-btn'));
                const activeTabIndex = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
                return {
                  stageTransform: stage?.style.transform ?? '',
                  stageClassName: stage?.className ?? '',
                  zoomText,
                  winW: window.innerWidth,
                  winH: window.innerHeight,
                  stageWidgets,
                  stageAcps,
                  pinnedAcps,
                  tabCount: tabs.length,
                  activeTabIndex,
                };
              })()`);

            const initial = await getSnapshot();
            expect(initial.stageAcps.length).toBe(1);
            expect(initial.stageAcps[0].id).toBe('acp-offscreen');
            // Issue #219 Viewport Visibility Guard automatically frames offscreen ACP cards into view on reload
            expect(initial.stageAcps[0].top).toBeGreaterThanOrEqual(30);
            expect(initial.stageAcps[0].bottom).toBeLessThanOrEqual(initial.winH);
            expect(initial.pinnedAcps).toEqual([{ id: 'acp-pinned', styleLeft: 24, styleTop: 74 }]);

            // Reset zoom to 100% ({0, 0, 1}) so negative-coord ACP card moves offscreen, then verify Fit to View button brings it back cleanly
            await page.evalJson(`(() => {
              document.querySelector('.zoom-readout-btn').click();
              return true;
            })()`);
            await sleep(300);
            const afterManualReset = await getSnapshot();
            expect(afterManualReset.stageAcps[0].top).toBeLessThan(0);

            // 2. Click Fit to View button -> negative-coord ACP & stage widgets both come completely inside viewport, then animation class clears cleanly
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-fit-view-btn"]').click();
              return true;
            })()`);
            await sleep(340);

            const afterFit = await getSnapshot();
            const fitT = parseTransform(afterFit.stageTransform);
            expect(fitT.scale).toBeLessThan(1);
            expect(afterFit.stageClassName).not.toContain('is-viewport-animating');
            for (const card of [...afterFit.stageWidgets, ...afterFit.stageAcps]) {
              expect(card.left).toBeGreaterThanOrEqual(0);
              expect(card.top).toBeGreaterThanOrEqual(30);
              expect(card.right).toBeLessThanOrEqual(afterFit.winW);
              expect(card.bottom).toBeLessThanOrEqual(afterFit.winH);
            }

            // Typing/focus in an editable input blocks Shift+1; outside inputs Shift+1 triggers Fit to View after 100% reset
            await page.evalJson(`(() => {
              document.querySelector('.zoom-readout-btn').click();
              return true;
            })()`);
            await sleep(300);
            await page.waitFor<boolean>(
              `Boolean(document.querySelector('.acp-session-card[data-session-id="acp-offscreen"] input, .acp-session-card[data-session-id="acp-offscreen"] textarea'))`,
            );
            await page.evalJson(`(() => {
              const input = document.querySelector('.acp-session-card[data-session-id="acp-offscreen"] input, .acp-session-card[data-session-id="acp-offscreen"] textarea');
              input.focus();
              return true;
            })()`);

            const afterResetTo100 = await getSnapshot();
            expect(afterResetTo100.zoomText).toBe('100%');

            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: '!',
              code: 'Digit1',
              modifiers: 8, // Shift
              windowsVirtualKeyCode: 49,
              nativeVirtualKeyCode: 49,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: '!',
              code: 'Digit1',
              modifiers: 8,
            });
            await sleep(100);
            expect((await getSnapshot()).zoomText).toBe('100%');

            // Blur editable input and press Shift+1 -> Fits all cards again!
            await page.evalJson(`(() => {
              if (document.activeElement && typeof document.activeElement.blur === 'function') {
                document.activeElement.blur();
              }
              return true;
            })()`);
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: '!',
              code: 'Digit1',
              modifiers: 8,
              windowsVirtualKeyCode: 49,
              nativeVirtualKeyCode: 49,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: '!',
              code: 'Digit1',
              modifiers: 8,
            });
            await sleep(340);
            const afterShortcutFit = await getSnapshot();
            expect(parseTransform(afterShortcutFit.stageTransform).scale).toBeCloseTo(fitT.scale, 2);

            // Double-click zoom readout resets on clicks and Fits on double-click too
            await page.evalJson(`(() => {
              const btn = document.querySelector('.zoom-readout-btn');
              btn.click();
              btn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
              return true;
            })()`);
            await sleep(340);
            const afterDblClickFit = await getSnapshot();
            expect(parseTransform(afterDblClickFit.stageTransform).scale).toBeCloseTo(fitT.scale, 2);

            // 3. Create a second canvas, zoom it to a distinct viewport, switch canvases, and verify per-canvas viewport persistence across switch & reload
            await page.evalJson(`(() => {
              document.querySelector('.canvas-add-tab-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const input = document.querySelector('.canvas-inline-input');
                  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                  setter.call(input, 'Canvas Two');
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  document.querySelector('.canvas-inline-submit').click();
                  setTimeout(() => resolve(true), 120);
                }, 60);
              });
            })()`);

            const freshCanvasTwo = await getSnapshot();
            const newTabIdx = freshCanvasTwo.tabCount - 1;
            expect(newTabIdx).toBeGreaterThanOrEqual(1);
            expect(freshCanvasTwo.activeTabIndex).toBe(newTabIdx);
            expect(freshCanvasTwo.zoomText).toBe('100%');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-zoom-in-btn"]').click();
              document.querySelector('[data-testid="canvas-zoom-in-btn"]').click();
              return true;
            })()`);
            await sleep(100);
            const zoomedCanvasTwo = await getSnapshot();
            expect(parseTransform(zoomedCanvasTwo.stageTransform).scale).toBeGreaterThan(1.2);

            // Switch back to tab 0 -> restores fitted negative-card viewport!
            await page.evalJson(`(() => {
              document.querySelectorAll('[role="tab"].canvas-tab-btn')[0].click();
              return true;
            })()`);
            await sleep(120);
            const switchedBackToDefault = await getSnapshot();
            expect(switchedBackToDefault.activeTabIndex).toBe(0);
            expect(parseTransform(switchedBackToDefault.stageTransform).scale).toBeCloseTo(
              fitT.scale,
              2,
            );

            // Switch to newly created tab and reload page -> persists its zoomed viewport & tab 0 fitted viewport!
            await page.evalJson(`(() => {
              document.querySelectorAll('[role="tab"].canvas-tab-btn')[${newTabIdx}].click();
              return true;
            })()`);
            await sleep(100);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            const reloadedTabNew = await getSnapshot();
            expect(reloadedTabNew.activeTabIndex).toBe(newTabIdx);
            expect(parseTransform(reloadedTabNew.stageTransform).scale).toBeCloseTo(
              parseTransform(zoomedCanvasTwo.stageTransform).scale,
              2,
            );

            await page.evalJson(`(() => {
              document.querySelectorAll('[role="tab"].canvas-tab-btn')[0].click();
              return true;
            })()`);
            await sleep(120);
            const reloadedTab0 = await getSnapshot();
            expect(parseTransform(reloadedTab0.stageTransform).scale).toBeCloseTo(fitT.scale, 2);

            // 4. Test Grid, Masonry, and Focus auto-layout: moves offscreen unpinned ACP card onto stage alongside widgets with ZERO overlap, while keeping pinned ACP fixed
            for (const strategyIdx of [0, 1, 2]) {
              await page.evalJson(`(() => {
                document.querySelector('.layout-menu-trigger').click();
                return new Promise((resolve) => {
                  setTimeout(() => {
                    const items = document.querySelectorAll('[role="menuitemradio"].layout-menu-item');
                    items[${strategyIdx}].click();
                    setTimeout(() => resolve(true), 340);
                  }, 60);
                });
              })()`);

              const arranged = await getSnapshot();
              expect(arranged.zoomText).toBe('100%');
              expect(arranged.stageAcps.length).toBe(1);
              expect(arranged.stageAcps[0].x).toBeGreaterThanOrEqual(60);
              expect(arranged.stageAcps[0].y).toBeGreaterThanOrEqual(80);
              expect(arranged.pinnedAcps).toEqual([
                { id: 'acp-pinned', styleLeft: 24, styleTop: 74 },
              ]);

              const boxes = [...arranged.stageWidgets, ...arranged.stageAcps];
              expect(boxes.length).toBeGreaterThanOrEqual(3);
              for (let i = 0; i < boxes.length; i += 1) {
                for (let j = i + 1; j < boxes.length; j += 1) {
                  const a = boxes[i];
                  const b = boxes[j];
                  const ox = a.left < b.right && b.left < a.right;
                  const oy = a.top < b.bottom && b.top < a.bottom;
                  expect(ox && oy).toBe(false);
                }
              }
            }

            // Reload and confirm arranged ACP position persisted (did not revert to -420, -1020)
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            const persistedAfterReload = await getSnapshot();
            expect(persistedAfterReload.stageAcps[0].x).toBeGreaterThanOrEqual(60);
            expect(persistedAfterReload.stageAcps[0].y).toBeGreaterThanOrEqual(80);
            expect(persistedAfterReload.pinnedAcps).toEqual([
              { id: 'acp-pinned', styleLeft: 24, styleTop: 74 },
            ]);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
