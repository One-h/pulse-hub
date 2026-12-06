import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

interface RectSummary {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  selected: boolean;
  pinned: boolean;
  inPinnedLayer: boolean;
  inStageLayer: boolean;
}

function parseTransformScale(transformStr: string): number {
  const m = transformStr.match(/scale\(([^)]+)\)/);
  return m ? Number(m[1]) : 1;
}

describe('L3: Viewport-Pinned Floating Cards Dual-Layer Rendering, Clamping & Smooth Toggle (Issue #96)', () => {
  browserIt(
    'pins widget and ACP cards to viewport layer, resists canvas pan/zoom, clamps drag/resize/shrink, skips marquee/auto-layout, persists across reload, and unpins smoothly',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const ready = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]').length >= 2)`,
          );
          expect(ready).toBe(true);

          // 1. Create an ACP session card so we test both widget and ACP cards
          const acpId = await page.evalJson<string>(`(() => {
            const setVal = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            document.querySelector('.canvas-add-card-btn').click();
            return new Promise((resolve) => {
              setTimeout(() => {
                const cwdInput = document.querySelector('[data-testid="acp-cwd-input"]');
                setVal(cwdInput, '/tmp/projects/pinned-agent');
                document.querySelector('.add-card-acp-section button[type="submit"]').click();
                setTimeout(() => {
                  const card = document.querySelector('.acp-session-card[data-session-id]');
                  resolve(card ? card.getAttribute('data-session-id') : '');
                }, 140);
              }, 80);
            });
          })()`);
          expect(acpId).not.toBe('');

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
            await sleep(260);
          };

          const getCardRect = (id: string, kind: 'widget' | 'session'): Promise<RectSummary> =>
            page.evalJson<RectSummary>(`(() => {
              const attr = ${kind === 'widget' ? "'data-widget-id'" : "'data-session-id'"};
              const el = document.querySelector('.widget-frame[' + attr + '="' + ${JSON.stringify(id)} + '"]');
              const r = el.getBoundingClientRect();
              return {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
                selected: el.getAttribute('data-selected') === 'true',
                pinned: el.getAttribute('data-pinned') === 'true',
                inPinnedLayer: Boolean(el.closest('.pinned-cards-layer')),
                inStageLayer: Boolean(el.closest('.hybrid-canvas-stage')),
              };
            })()`);

          const getWidgetIds = await page.evalJson<string[]>(
            `Array.from(document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]')).map((el) => el.getAttribute('data-widget-id'))`,
          );
          expect(getWidgetIds.length).toBeGreaterThanOrEqual(2);
          const pinnedWidgetId = getWidgetIds[0];
          const stageWidgetId = getWidgetIds[1];

          // Pan slightly first before pinning so canvas coords != viewport coords
          const emptyPt = await page.evalJson<{ x: number; y: number } | null>(`(() => {
            const frames = Array.from(document.querySelectorAll('.widget-frame, .hud-dock, .bottom-dock'))
              .map((el) => el.getBoundingClientRect());
            for (let y = 140; y <= 620; y += 20) {
              for (let x = 80; x <= 1180; x += 20) {
                if (!frames.some((r) => x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10)) {
                  return { x, y };
                }
              }
            }
            return null;
          })()`);
          expect(emptyPt).not.toBeNull();
          await dispatchDrag(emptyPt!.x, emptyPt!.y, 70, 50);

          // 2. Verify layer z-index hierarchy and smooth pinning (no teleport on toggle)
          const beforePinRect = await getCardRect(pinnedWidgetId, 'widget');
          await page.evalJson(`document.querySelector('[data-pin-btn="' + ${JSON.stringify(pinnedWidgetId)} + '"]').click()`);
          await sleep(100);

          const afterPinRect = await getCardRect(pinnedWidgetId, 'widget');
          expect(afterPinRect.pinned).toBe(true);
          expect(afterPinRect.inPinnedLayer).toBe(true);
          expect(afterPinRect.inStageLayer).toBe(false);
          expect(Math.abs(afterPinRect.left - beforePinRect.left)).toBeLessThan(2);
          expect(Math.abs(afterPinRect.top - beforePinRect.top)).toBeLessThan(2);

          const zOrder = await page.evalJson<{
            stageZ: number;
            pinnedZ: number;
            hudZ: number;
            pinPressed: string | null;
          }>(`(() => {
            const stage = document.querySelector('.hybrid-canvas-stage');
            const pinned = document.querySelector('.pinned-cards-layer');
            const hud = document.querySelector('.hud-dock');
            const pinBtn = document.querySelector('[data-pin-btn="' + ${JSON.stringify(pinnedWidgetId)} + '"]');
            return {
              stageZ: Number(getComputedStyle(stage).zIndex || '0'),
              pinnedZ: Number(getComputedStyle(pinned).zIndex || '0'),
              hudZ: Number(getComputedStyle(hud).zIndex || '0'),
              pinPressed: pinBtn?.getAttribute('aria-pressed') ?? null,
            };
          })()`);
          expect(zOrder.pinnedZ).toBeGreaterThan(zOrder.stageZ);
          expect(zOrder.pinnedZ).toBeLessThan(zOrder.hudZ);
          expect(zOrder.pinPressed).toBe('true');

          // Also pin the ACP session card
          await page.evalJson(`document.querySelector('[data-pin-btn="' + ${JSON.stringify(acpId)} + '"]').click()`);
          await sleep(100);
          const acpPinnedBeforePan = await getCardRect(acpId, 'session');
          expect(acpPinnedBeforePan.pinned).toBe(true);
          expect(acpPinnedBeforePan.inPinnedLayer).toBe(true);

          // 3. Pan & zoom heavily -> unpinned stage card moves & scales; pinned widget & ACP cards stay fixed
          const stageBeforePan = await getCardRect(stageWidgetId, 'widget');
          const pinnedBeforePan = await getCardRect(pinnedWidgetId, 'widget');

          await dispatchDrag(emptyPt!.x, emptyPt!.y, 140, 80);
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="canvas-zoom-in-btn"]').click();
            document.querySelector('[data-testid="canvas-zoom-in-btn"]').click();
          })()`);
          await sleep(150);

          const stageTransform = await page.evalJson<string>(
            `document.querySelector('.hybrid-canvas-stage').style.transform`,
          );
          expect(parseTransformScale(stageTransform)).toBeGreaterThan(1.1);

          const stageAfterPan = await getCardRect(stageWidgetId, 'widget');
          const pinnedAfterPan = await getCardRect(pinnedWidgetId, 'widget');
          const acpAfterPan = await getCardRect(acpId, 'session');

          expect(Math.abs(stageAfterPan.left - stageBeforePan.left)).toBeGreaterThan(30);
          expect(Math.abs(stageAfterPan.width - stageBeforePan.width)).toBeGreaterThan(20);

          expect(pinnedAfterPan.left).toBeCloseTo(pinnedBeforePan.left, 1);
          expect(pinnedAfterPan.top).toBeCloseTo(pinnedBeforePan.top, 1);
          expect(pinnedAfterPan.width).toBeCloseTo(pinnedBeforePan.width, 1);
          expect(pinnedAfterPan.height).toBeCloseTo(pinnedBeforePan.height, 1);

          expect(acpAfterPan.left).toBeCloseTo(acpPinnedBeforePan.left, 1);
          expect(acpAfterPan.top).toBeCloseTo(acpPinnedBeforePan.top, 1);
          expect(acpAfterPan.width).toBeCloseTo(acpPinnedBeforePan.width, 1);

          // 4. Drag pinned card to top-left & bottom-right extremes -> clamps inside dock safe area
          const dragPt1 = {
            x: pinnedAfterPan.left + 80,
            y: pinnedAfterPan.top + 15,
          };
          await dispatchDrag(dragPt1.x, dragPt1.y, -900, -900);
          const dockBounds = await page.evalJson<{
            hudBottom: number;
            bottomDockTop: number;
          }>(`(() => ({
            hudBottom: document.querySelector('.hud-dock').getBoundingClientRect().bottom,
            bottomDockTop: document.querySelector('.bottom-dock').getBoundingClientRect().top,
          }))()`);
          const clampedTopLeft = await getCardRect(pinnedWidgetId, 'widget');
          expect(clampedTopLeft.left).toBeGreaterThanOrEqual(16);
          expect(clampedTopLeft.top).toBeGreaterThanOrEqual(Math.floor(dockBounds.hudBottom));

          await dispatchDrag(clampedTopLeft.left + 80, clampedTopLeft.top + 15, 1600, 1200);
          const clampedBottomRight = await getCardRect(pinnedWidgetId, 'widget');
          expect(clampedBottomRight.right).toBeLessThanOrEqual(1280 - 16);
          expect(clampedBottomRight.bottom).toBeLessThanOrEqual(Math.ceil(dockBounds.bottomDockTop));

          // Move pinned card back into a roomy spot and resize (at 1:1 scale even while canvas zoomed!)
          await dispatchDrag(clampedBottomRight.left + 80, clampedBottomRight.top + 15, -400, -240);
          const preResize = await getCardRect(pinnedWidgetId, 'widget');
          await dispatchDrag(preResize.right - 6, preResize.bottom - 6, 40, 40);
          const postResize = await getCardRect(pinnedWidgetId, 'widget');
          expect(Math.round(postResize.width - preResize.width)).toBe(40);
          expect(Math.round(postResize.height - preResize.height)).toBe(40);

          // 5. Window shrink clamping: narrow viewport pushes pinned card inside safe bounds
          await page.cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 780,
            height: 540,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(280);
          const shrunkBounds = await page.evalJson<{
            card: RectSummary;
            hudBottom: number;
            bottomDockTop: number;
          }>(`(() => {
            const el = document.querySelector('.widget-frame[data-widget-id="' + ${JSON.stringify(pinnedWidgetId)} + '"]');
            const r = el.getBoundingClientRect();
            return {
              card: {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
                selected: el.getAttribute('data-selected') === 'true',
                pinned: el.getAttribute('data-pinned') === 'true',
                inPinnedLayer: Boolean(el.closest('.pinned-cards-layer')),
                inStageLayer: Boolean(el.closest('.hybrid-canvas-stage')),
              },
              hudBottom: document.querySelector('.hud-dock').getBoundingClientRect().bottom,
              bottomDockTop: document.querySelector('.bottom-dock').getBoundingClientRect().top,
            };
          })()`);
          expect(shrunkBounds.card.right).toBeLessThanOrEqual(780 - 16);
          expect(shrunkBounds.card.bottom).toBeLessThanOrEqual(Math.ceil(shrunkBounds.bottomDockTop));
          expect(shrunkBounds.card.top).toBeGreaterThanOrEqual(Math.floor(shrunkBounds.hudBottom));

          // Restore viewport size
          await page.cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(260);

          // 6. Marquee selection skips pinned cards while selecting stage cards
          await page.evalJson(`document.querySelector('[data-canvas-marquee-toggle="true"]').click()`);
          await sleep(60);
          await dispatchDrag(20, 75, 1200, 620);
          const pinnedAfterMarquee = await getCardRect(pinnedWidgetId, 'widget');
          const acpAfterMarquee = await getCardRect(acpId, 'session');
          const stageAfterMarquee = await getCardRect(stageWidgetId, 'widget');
          expect(pinnedAfterMarquee.selected).toBe(false);
          expect(acpAfterMarquee.selected).toBe(false);
          expect(stageAfterMarquee.selected).toBe(true);
          // Turn marquee off
          await page.evalJson(`document.querySelector('[data-canvas-marquee-toggle="true"]').click()`);
          await sleep(60);

          // 7. Auto-layout rearranges stage cards without moving pinned cards
          const pinnedBeforeAutoLayout = await getCardRect(pinnedWidgetId, 'widget');
          await page.evalJson(`(() => {
            document.querySelector('.layout-menu-trigger').click();
            setTimeout(() => {
              const items = document.querySelectorAll('.layout-menu-popover .layout-menu-item');
              if (items[1]) items[1].click();
              else if (items[0]) items[0].click();
            }, 50);
          })()`);
          await sleep(320);

          const pinnedAfterAutoLayout = await getCardRect(pinnedWidgetId, 'widget');
          expect(pinnedAfterAutoLayout.left).toBeCloseTo(pinnedBeforeAutoLayout.left, 1);
          expect(pinnedAfterAutoLayout.top).toBeCloseTo(pinnedBeforeAutoLayout.top, 1);

          // 8. Reload persistence: pinned state & coordinates survive reload
          await page.reload({ waitAfterLoadMs: 700 });
          const pinnedAfterReload = await getCardRect(pinnedWidgetId, 'widget');
          const acpAfterReload = await getCardRect(acpId, 'session');
          expect(pinnedAfterReload.pinned).toBe(true);
          expect(pinnedAfterReload.inPinnedLayer).toBe(true);
          expect(pinnedAfterReload.left).toBeCloseTo(pinnedAfterAutoLayout.left, 1);
          expect(pinnedAfterReload.top).toBeCloseTo(pinnedAfterAutoLayout.top, 1);
          expect(pinnedAfterReload.width).toBeCloseTo(pinnedAfterAutoLayout.width, 1);
          expect(acpAfterReload.pinned).toBe(true);
          expect(acpAfterReload.inPinnedLayer).toBe(true);

          // 9. Pan + zoom again, then unpin smoothly -> moves back to stage at identical screen top-left
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="canvas-zoom-out-btn"]').click();
          })()`);
          await sleep(120);
          const beforeUnpinRect = await getCardRect(pinnedWidgetId, 'widget');
          await page.evalJson(`document.querySelector('[data-pin-btn="' + ${JSON.stringify(pinnedWidgetId)} + '"]').click()`);
          await sleep(260);

          const afterUnpinRect = await getCardRect(pinnedWidgetId, 'widget');
          expect(afterUnpinRect.pinned).toBe(false);
          expect(afterUnpinRect.inStageLayer).toBe(true);
          expect(afterUnpinRect.inPinnedLayer).toBe(false);
          expect(Math.abs(afterUnpinRect.left - beforeUnpinRect.left)).toBeLessThan(2);
          expect(Math.abs(afterUnpinRect.top - beforeUnpinRect.top)).toBeLessThan(2);

          expect(page.errors).toEqual([]);
        });
      });
    },
    60_000,
  );
});
