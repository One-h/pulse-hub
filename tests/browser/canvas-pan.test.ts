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

interface StageSnapshot {
  stageTransform: string;
  stagePointerEvents: string;
  framePointerEvents: string;
  emptyPt: { x: number; y: number; hitClass: string } | null;
  firstFrameStyle: { left: string; top: string } | null;
  dragBarPt: { x: number; y: number } | null;
  contentPt: { x: number; y: number } | null;
}

describe('L2: Real Browser Main Canvas Pan, Zoom+Pan & Card Interaction Regression', () => {
  browserIt(
    'pans canvas smoothly from empty space before and after zoom without breaking card drag or content clicks',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`);
          const ready = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelector('.widget-frame'))`,
          );
          expect(ready).toBe(true);

          const getStageSnapshot = () =>
            page.evalJson<StageSnapshot>(`(() => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const root = document.querySelector('.hybrid-canvas-root');
              const frames = Array.from(document.querySelectorAll('.widget-frame'));
              const firstFrame = frames[0];
              const dragBar = firstFrame?.querySelector('.widget-drag-bar');
              const content = firstFrame?.querySelector('.widget-content');
              const frameRects = frames.map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });
              const dockRects = Array.from(document.querySelectorAll('.hud-dock, .bottom-dock')).map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });
              let emptyPt = null;
              for (let y = 120; y <= 620 && !emptyPt; y += 20) {
                for (let x = 60; x <= 1220 && !emptyPt; x += 20) {
                  const hits = [...frameRects, ...dockRects].some(
                    (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                  );
                  if (!hits) {
                    const hitEl = document.elementFromPoint(x, y);
                    if (hitEl === root) {
                      emptyPt = { x, y, hitClass: hitEl.className };
                    }
                  }
                }
              }
              const dbRect = dragBar?.getBoundingClientRect();
              const contentRect = content?.getBoundingClientRect();
              return {
                stageTransform: stage?.style.transform ?? '',
                stagePointerEvents: stage ? getComputedStyle(stage).pointerEvents : '',
                framePointerEvents: firstFrame ? getComputedStyle(firstFrame).pointerEvents : '',
                emptyPt,
                firstFrameStyle: firstFrame ? { left: firstFrame.style.left, top: firstFrame.style.top } : null,
                dragBarPt: dbRect ? { x: dbRect.left + 40, y: dbRect.top + dbRect.height / 2 } : null,
                contentPt: contentRect
                  ? { x: contentRect.left + contentRect.width / 2, y: contentRect.top + contentRect.height / 2 }
                  : null,
              };
            })()`);

          const dispatchDrag = async (
            startX: number,
            startY: number,
            dx: number,
            dy: number,
            button: 'left' | 'middle' = 'left',
          ) => {
            const buttonsMask = button === 'middle' ? 4 : 1;
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: startX,
              y: startY,
              button,
              buttons: buttonsMask,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx / 2,
              y: startY + dy / 2,
              button,
              buttons: buttonsMask,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx,
              y: startY + dy,
              button,
              buttons: buttonsMask,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: startX + dx,
              y: startY + dy,
              button,
              buttons: 0,
              clickCount: 1,
            });
            await sleep(80);
          };

          const initial = await getStageSnapshot();
          expect(initial.stagePointerEvents).toBe('none');
          expect(initial.framePointerEvents).toBe('auto');
          expect(initial.emptyPt).not.toBeNull();

          // 1. Select mode (default V): card drag moves card without panning canvas, and content drag does not pan
          const initialT = parseTransform(initial.stageTransform);
          const dragPt = initial.dragBarPt!;
          const frameBeforeDrag = initial.firstFrameStyle!;
          await dispatchDrag(dragPt.x, dragPt.y, 40, 40);

          const afterCardDrag = await getStageSnapshot();
          const afterCardDragT = parseTransform(afterCardDrag.stageTransform);
          expect(afterCardDragT.x).toBeCloseTo(initialT.x, 1);
          expect(afterCardDragT.y).toBeCloseTo(initialT.y, 1);
          expect(afterCardDrag.firstFrameStyle).not.toEqual(frameBeforeDrag);

          const contentPt = afterCardDrag.contentPt!;
          await dispatchDrag(contentPt.x, contentPt.y, 60, 60);
          const afterContentClick = await getStageSnapshot();
          const afterContentClickT = parseTransform(afterContentClick.stageTransform);
          expect(afterContentClickT.x).toBeCloseTo(afterCardDragT.x, 1);
          expect(afterContentClickT.y).toBeCloseTo(afterCardDragT.y, 1);

          // 2. Select mode empty-space marquee does not pan canvas
          const emptyPt = afterContentClick.emptyPt!;
          await dispatchDrag(emptyPt.x, emptyPt.y, 80, 60);
          const afterMarquee = await getStageSnapshot();
          const afterMarqueeT = parseTransform(afterMarquee.stageTransform);
          expect(afterMarqueeT.x).toBeCloseTo(afterContentClickT.x, 1);
          expect(afterMarqueeT.y).toBeCloseTo(afterContentClickT.y, 1);

          // 3. Middle-button pan in empty space works even in Select mode
          await dispatchDrag(emptyPt.x, emptyPt.y, 60, 40, 'middle');
          const afterMiddlePan = await getStageSnapshot();
          const afterMiddlePanT = parseTransform(afterMiddlePan.stageTransform);
          expect(afterMiddlePanT.x).toBeCloseTo(afterMarqueeT.x + 60, 1);
          expect(afterMiddlePanT.y).toBeCloseTo(afterMarqueeT.y + 40, 1);

          // 4. Space temporary pan in empty space works in Select mode
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(40);
          await dispatchDrag(afterMiddlePan.emptyPt!.x, afterMiddlePan.emptyPt!.y, 50, 30);
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(40);

          const afterSpacePan = await getStageSnapshot();
          const afterSpacePanT = parseTransform(afterSpacePan.stageTransform);
          expect(afterSpacePanT.x).toBeCloseTo(afterMiddlePanT.x + 50, 1);
          expect(afterSpacePanT.y).toBeCloseTo(afterMiddlePanT.y + 30, 1);

          // 5. Hand mode (H): pan empty canvas space at 100% zoom, then zoom & pan again
          await page.evalJson(`document.querySelector('[data-canvas-mode-btn="pan"]')?.click()`);
          await sleep(40);

          const beforeHandPan = await getStageSnapshot();
          const beforeHandPanT = parseTransform(beforeHandPan.stageTransform);
          await dispatchDrag(beforeHandPan.emptyPt!.x, beforeHandPan.emptyPt!.y, 130, 75);

          const afterPan = await getStageSnapshot();
          const afterPanT = parseTransform(afterPan.stageTransform);
          expect(afterPanT.x).toBeCloseTo(beforeHandPanT.x + 130, 1);
          expect(afterPanT.y).toBeCloseTo(beforeHandPanT.y + 75, 1);
          expect(afterPanT.scale).toBeCloseTo(1, 3);

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: afterPan.emptyPt!.x,
            y: afterPan.emptyPt!.y,
            deltaX: 0,
            deltaY: 120,
          });
          await sleep(80);

          const afterZoom = await getStageSnapshot();
          const afterZoomT = parseTransform(afterZoom.stageTransform);
          expect(afterZoomT.scale).toBeLessThan(1);
          expect(afterZoom.emptyPt).not.toBeNull();

          await dispatchDrag(afterZoom.emptyPt!.x, afterZoom.emptyPt!.y, -90, 50);
          const afterZoomPan = await getStageSnapshot();
          const afterZoomPanT = parseTransform(afterZoomPan.stageTransform);
          expect(afterZoomPanT.scale).toBeCloseTo(afterZoomT.scale, 4);
          expect(afterZoomPanT.x).toBeCloseTo(afterZoomT.x - 90, 1);
          expect(afterZoomPanT.y).toBeCloseTo(afterZoomT.y + 50, 1);

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
