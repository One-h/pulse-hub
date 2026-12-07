import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

interface ParsedTransform {
  x: number;
  y: number;
  scale: number;
}

function parseTransform(transformStr: string): ParsedTransform {
  const translateMatch = transformStr.match(/translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)/);
  const scaleMatch = transformStr.match(/scale\(([^)]+)\)/);
  return {
    x: translateMatch ? Number(translateMatch[1]) : Number.NaN,
    y: translateMatch ? Number(translateMatch[2]) : Number.NaN,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  };
}

describe('L2: Real Browser macOS Trackpad Two-Finger Pan, Smooth Pinch Zoom & WebKit Gesture Support (Issue #142)', () => {
  browserIt(
    'pans 2D on two-finger wheel, zooms smoothly on ctrl/meta wheel & WebKit gesturechange, preserves card scroll priority and edge-adapted scroll',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 600 });

          const ready = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.widget-frame').length >= 2)`,
          );
          expect(ready).toBe(true);

          const getStageTransform = async (): Promise<ParsedTransform> => {
            const raw = await page.evalJson<string>(
              `document.querySelector('.hybrid-canvas-stage')?.style.transform ?? ''`,
            );
            return parseTransform(raw);
          };

          const findEmptyPoint = () =>
            page.evalJson<{ x: number; y: number } | null>(`(() => {
              const root = document.querySelector('.hybrid-canvas-root');
              const blocked = Array.from(document.querySelectorAll('.widget-frame, .hud-dock, .bottom-dock')).map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });
              for (let y = 120; y <= 620; y += 20) {
                for (let x = 60; x <= 1220; x += 20) {
                  const hits = blocked.some(
                    (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                  );
                  if (!hits && document.elementFromPoint(x, y) === root) {
                    return { x, y };
                  }
                }
              }
              return null;
            })()`);

          const emptyPt = await findEmptyPoint();
          expect(emptyPt).not.toBeNull();

          const initialT = await getStageTransform();
          expect(initialT.scale).toBeCloseTo(1, 3);

          // 1. Pure horizontal two-finger swipe (deltaY === 0) pans horizontally and NEVER shrinks scale
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: emptyPt!.x,
            y: emptyPt!.y,
            deltaX: 75,
            deltaY: 0,
          });
          await sleep(80);
          const afterHorizontal = await getStageTransform();
          expect(afterHorizontal.x).toBeCloseTo(initialT.x - 75, 1);
          expect(afterHorizontal.y).toBeCloseTo(initialT.y, 1);
          expect(afterHorizontal.scale).toBeCloseTo(1, 4);

          // 2. Diagonal two-finger trackpad pan updates both offsetX and offsetY while preserving scale
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: emptyPt!.x,
            y: emptyPt!.y,
            deltaX: -45,
            deltaY: 90,
          });
          await sleep(80);
          const afterDiagonal = await getStageTransform();
          expect(afterDiagonal.x).toBeCloseTo(afterHorizontal.x + 45, 1);
          expect(afterDiagonal.y).toBeCloseTo(afterHorizontal.y - 90, 1);
          expect(afterDiagonal.scale).toBeCloseTo(1, 4);

          // 3. Verify native non-passive listener prevents default and ignores zero-delta wheel
          const nonPassiveCheck = await page.evalJson<{
            panPrevented: boolean;
            zeroPrevented: boolean;
            ctrlHorizontalPrevented: boolean;
          }>(`(() => {
            const root = document.querySelector('.hybrid-canvas-root');
            const panEvt = new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              clientX: ${emptyPt!.x},
              clientY: ${emptyPt!.y},
              deltaX: 10,
              deltaY: 20,
            });
            root.dispatchEvent(panEvt);

            const zeroEvt = new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              clientX: ${emptyPt!.x},
              clientY: ${emptyPt!.y},
              deltaX: 0,
              deltaY: 0,
            });
            root.dispatchEvent(zeroEvt);

            const ctrlHorizontalEvt = new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              clientX: ${emptyPt!.x},
              clientY: ${emptyPt!.y},
              deltaX: 50,
              deltaY: 0,
            });
            root.dispatchEvent(ctrlHorizontalEvt);

            return {
              panPrevented: panEvt.defaultPrevented,
              zeroPrevented: zeroEvt.defaultPrevented,
              ctrlHorizontalPrevented: ctrlHorizontalEvt.defaultPrevented,
            };
          })()`);
          await sleep(60);
          expect(nonPassiveCheck.panPrevented).toBe(true);
          expect(nonPassiveCheck.ctrlHorizontalPrevented).toBe(true);
          const afterSyntheticPan = await getStageTransform();
          expect(afterSyntheticPan.x).toBeCloseTo(afterDiagonal.x - 10, 1);
          expect(afterSyntheticPan.y).toBeCloseTo(afterDiagonal.y - 20, 1);
          expect(afterSyntheticPan.scale).toBeCloseTo(1, 4);

          // 4. Trackpad pinch (ctrlKey: true) smooth continuous zoom anchored at cursor
          const cursorX = emptyPt!.x;
          const cursorY = emptyPt!.y;
          const anchorWorldBefore = {
            x: (cursorX - afterSyntheticPan.x) / afterSyntheticPan.scale,
            y: (cursorY - afterSyntheticPan.y) / afterSyntheticPan.scale,
          };

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: cursorX,
            y: cursorY,
            modifiers: 2, // Ctrl
            deltaX: 0,
            deltaY: -6,
          });
          await sleep(60);
          const afterSmallPinch = await getStageTransform();
          const smallStepDelta = afterSmallPinch.scale - afterSyntheticPan.scale;
          expect(smallStepDelta).toBeGreaterThan(0.01);
          expect(smallStepDelta).toBeLessThan(0.07); // strictly smoother than legacy fixed 1.08

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: cursorX,
            y: cursorY,
            modifiers: 2, // Ctrl
            deltaX: 0,
            deltaY: -20,
          });
          await sleep(60);
          const afterLargerPinch = await getStageTransform();
          const largerStepDelta = afterLargerPinch.scale - afterSmallPinch.scale;
          expect(largerStepDelta).toBeGreaterThan(smallStepDelta * 2);

          // World point under cursor remains anchored after zoom
          expect((cursorX - afterLargerPinch.x) / afterLargerPinch.scale).toBeCloseTo(
            anchorWorldBefore.x,
            1,
          );
          expect((cursorY - afterLargerPinch.y) / afterLargerPinch.scale).toBeCloseTo(
            anchorWorldBefore.y,
            1,
          );

          // 5. Cmd + wheel (metaKey: true) zooms out smoothly
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: cursorX,
            y: cursorY,
            modifiers: 4, // Meta / Command
            deltaX: 0,
            deltaY: 20,
          });
          await sleep(60);
          const afterMetaZoomOut = await getStageTransform();
          expect(afterMetaZoomOut.scale).toBeCloseTo(afterSmallPinch.scale, 2);

          // 6. WebKit gesturestart / gesturechange / gestureend (macOS WKWebView pinch) + ctrl-wheel dedup
          const beforeGesture = await getStageTransform();
          const gestureResult = await page.evalJson<{
            startPrevented: boolean;
            change1Prevented: boolean;
            dupWheelPrevented: boolean;
            change2Prevented: boolean;
            endPrevented: boolean;
          }>(`(() => {
            const root = document.querySelector('.hybrid-canvas-root');
            const makeGesture = (type, scale) => {
              const evt = new UIEvent(type, { bubbles: true, cancelable: true });
              Object.defineProperty(evt, 'scale', { value: scale });
              Object.defineProperty(evt, 'clientX', { value: ${cursorX} });
              Object.defineProperty(evt, 'clientY', { value: ${cursorY} });
              return evt;
            };

            const startEvt = makeGesture('gesturestart', 1);
            root.dispatchEvent(startEvt);

            const change1 = makeGesture('gesturechange', 1.12);
            root.dispatchEvent(change1);

            // Concurrent ctrlKey wheel during active WebKit gesture must preventDefault but NOT double-zoom
            const dupWheel = new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              clientX: ${cursorX},
              clientY: ${cursorY},
              deltaX: 0,
              deltaY: -20,
            });
            root.dispatchEvent(dupWheel);

            const change2 = makeGesture('gesturechange', 1.25);
            root.dispatchEvent(change2);

            const endEvt = makeGesture('gestureend', 1.25);
            root.dispatchEvent(endEvt);

            return {
              startPrevented: startEvt.defaultPrevented,
              change1Prevented: change1.defaultPrevented,
              dupWheelPrevented: dupWheel.defaultPrevented,
              change2Prevented: change2.defaultPrevented,
              endPrevented: endEvt.defaultPrevented,
            };
          })()`);
          await sleep(80);
          expect(gestureResult).toEqual({
            startPrevented: true,
            change1Prevented: true,
            dupWheelPrevented: true,
            change2Prevented: true,
            endPrevented: true,
          });
          const afterGesture = await getStageTransform();
          expect(afterGesture.scale).toBeCloseTo(beforeGesture.scale * 1.25, 2);

          // Reset viewport before scrollable-card & edge-adapted checks
          await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
          await sleep(100);

          // 7. Scrollable card content takes wheel priority over canvas pan
          await page.evalJson(`document.querySelector('.canvas-add-card-btn')?.click()`);
          await sleep(120);
          const installedWatcher = await page.evalJson<boolean>(`(() => {
            const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
            const btn = rows
              .find((el) =>
                el.textContent?.includes('GitHub 研发巡检') || el.textContent?.includes('GitHub Dev Watcher'),
              )
              ?.querySelector('button');
            if (!btn) return false;
            btn.click();
            return true;
          })()`);
          expect(installedWatcher).toBe(true);
          const watcherReady = await page.waitFor<boolean>(
            `Boolean(document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] .schema-card-body'))`,
          );
          expect(watcherReady).toBe(true);
          await page.evalJson(`document.querySelector('.canvas-add-card-btn')?.click()`);
          await sleep(100);

          const watcherInfo = await page.evalJson<{
            pt: { x: number; y: number } | null;
            hasOverflow: boolean;
          }>(`(() => {
            const card = document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"]');
            const body = card?.querySelector('.schema-card-body');
            if (body && body.scrollHeight <= body.clientHeight + 20) {
              const content = card.querySelector('.widget-content');
              if (content) content.style.height = '180px';
            }
            const rect = body?.getBoundingClientRect();
            return {
              pt: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
              hasOverflow: Boolean(body && body.scrollHeight > body.clientHeight + 1),
            };
          })()`);
          expect(watcherInfo.hasOverflow).toBe(true);
          const beforeCardScrollT = await getStageTransform();
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: watcherInfo.pt!.x,
            y: watcherInfo.pt!.y,
            deltaX: 0,
            deltaY: 120,
          });
          await sleep(80);
          const cardScrollAfter = await page.evalJson<{ scrollTop: number; transform: string }>(`(() => {
            const body = document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] .schema-card-body');
            const stage = document.querySelector('.hybrid-canvas-stage');
            return { scrollTop: body?.scrollTop ?? 0, transform: stage?.style.transform ?? '' };
          })()`);
          const afterCardScrollT = parseTransform(cardScrollAfter.transform);
          expect(cardScrollAfter.scrollTop).toBeGreaterThan(0);
          expect(afterCardScrollT.x).toBeCloseTo(beforeCardScrollT.x, 1);
          expect(afterCardScrollT.y).toBeCloseTo(beforeCardScrollT.y, 1);
          expect(afterCardScrollT.scale).toBeCloseTo(beforeCardScrollT.scale, 3);

          // 8. Edge-adapted single-column mode scroll does not regress
          await page.evalJson(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-settings-trigger"]').click();
            await delay(120);
            document.querySelector('[data-testid="settings-tab-desktop"]').click();
            await delay(120);
            document.querySelector('[data-edge-slot="right"] .edge-test-btn').click();
            await delay(320);
          })()`);

          const edgeAdapted = await page.evalJson<string | null>(
            `document.querySelector('.hybrid-canvas-root')?.getAttribute('data-edge-adapted') ?? null`,
          );
          expect(edgeAdapted).toBe('true');

          const edgeBeforeT = await getStageTransform();
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: 200,
            y: 260,
            deltaX: 35,
            deltaY: 160,
          });
          await sleep(120);
          const edgeAfterScrollT = await getStageTransform();
          // Single-column mode keeps offsetX locked at 0 and scrolls vertically
          expect(edgeAfterScrollT.x).toBeCloseTo(0, 1);
          expect(edgeAfterScrollT.y).toBeLessThan(edgeBeforeT.y - 40);
          expect(edgeAfterScrollT.scale).toBeCloseTo(1, 3);

          // 9. Zero console/page errors
          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
