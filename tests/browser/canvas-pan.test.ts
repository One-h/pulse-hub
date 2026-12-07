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

function snap20(val: number): number {
  const snapped = Math.round(val / 20) * 20;
  return snapped === 0 ? 0 : snapped;
}

interface FrameBounds {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  styleLeft: number;
  styleTop: number;
  contentW: number;
  contentH: number;
  selected: boolean;
}

interface StageSnapshot {
  canvasMode: string | null;
  rootCursor: string;
  stageTransform: string;
  stagePointerEvents: string;
  framePointerEvents: string;
  marqueeTogglePressed: string | null;
  hasLegacyModeButtons: boolean;
  selectionStatusText: string | null;
  frames: FrameBounds[];
  emptyPt: { x: number; y: number } | null;
  firstDragBarPt: { x: number; y: number } | null;
  firstResizeHandlePt: { x: number; y: number } | null;
  secondContentPt: { x: number; y: number } | null;
}

describe('L2: Real Browser Unified Default Canvas Pan, Card Interaction, Marquee & Override Pan', () => {
  browserIt(
    'supports default empty-space pan, full card interactions, Shift/toggle marquee, Esc exit, and Space/middle card pan overrides',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`);
          const ready = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.widget-frame').length >= 2)`,
          );
          expect(ready).toBe(true);

          const getSnapshot = () =>
            page.evalJson<StageSnapshot>(`(() => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const root = document.querySelector('.hybrid-canvas-root');
              const frames = Array.from(document.querySelectorAll('.widget-frame'));
              const firstFrame = frames[0];
              const secondFrame = frames[1];
              const dragBar = firstFrame?.querySelector('.widget-drag-bar');
              const resizeHandle = firstFrame?.querySelector('.widget-resize-handle');
              const secondContent = secondFrame?.querySelector('.widget-content');

              const frameInfos = frames.map((el) => {
                const r = el.getBoundingClientRect();
                const contentEl = el.querySelector('.widget-content');
                return {
                  id: el.getAttribute('data-widget-id') ?? '',
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  styleLeft: parseFloat(el.style.left || '0'),
                  styleTop: parseFloat(el.style.top || '0'),
                  contentW: contentEl ? parseFloat(contentEl.style.width || '0') : 0,
                  contentH: contentEl ? parseFloat(contentEl.style.height || '0') : 0,
                  selected: el.getAttribute('data-selected') === 'true',
                };
              });

              const dockRects = Array.from(document.querySelectorAll('.hud-dock, .bottom-dock')).map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });

              let emptyPt = null;
              for (let y = 120; y <= 620 && !emptyPt; y += 20) {
                for (let x = 60; x <= 1220 && !emptyPt; x += 20) {
                  const hits = [...frameInfos, ...dockRects].some(
                    (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                  );
                  if (!hits && document.elementFromPoint(x, y) === root) {
                    emptyPt = { x, y };
                  }
                }
              }

              const dbRect = dragBar?.getBoundingClientRect();
              const rhRect = resizeHandle?.getBoundingClientRect();
              const scRect = secondContent?.getBoundingClientRect();
              const marqueeBtn = document.querySelector('[data-canvas-marquee-toggle="true"]');

              return {
                canvasMode: root?.getAttribute('data-canvas-mode') ?? null,
                rootCursor: root ? getComputedStyle(root).cursor : '',
                stageTransform: stage?.style.transform ?? '',
                stagePointerEvents: stage ? getComputedStyle(stage).pointerEvents : '',
                framePointerEvents: firstFrame ? getComputedStyle(firstFrame).pointerEvents : '',
                marqueeTogglePressed: marqueeBtn?.getAttribute('aria-pressed') ?? null,
                hasLegacyModeButtons: Boolean(
                  document.querySelector('[data-canvas-mode-btn="select"], [data-canvas-mode-btn="pan"]'),
                ),
                selectionStatusText:
                  document.querySelector('[data-testid="selection-status"]')?.textContent ?? null,
                frames: frameInfos,
                emptyPt,
                firstDragBarPt: dbRect ? { x: dbRect.left + 40, y: dbRect.top + dbRect.height / 2 } : null,
                firstResizeHandlePt: rhRect
                  ? { x: rhRect.left + rhRect.width / 2, y: rhRect.top + rhRect.height / 2 }
                  : null,
                secondContentPt: scRect
                  ? { x: scRect.left + scRect.width / 2, y: scRect.top + scRect.height / 2 }
                  : null,
              };
            })()`);

          const dispatchDrag = async (
            startX: number,
            startY: number,
            dx: number,
            dy: number,
            options?: { button?: 'left' | 'middle'; modifiers?: number },
          ) => {
            const button = options?.button ?? 'left';
            const modifiers = options?.modifiers ?? 0;
            const buttonsMask = button === 'middle' ? 4 : 1;
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: startX,
              y: startY,
              button,
              buttons: buttonsMask,
              clickCount: 1,
              modifiers,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx / 2,
              y: startY + dy / 2,
              button,
              buttons: buttonsMask,
              modifiers,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: startX + dx,
              y: startY + dy,
              button,
              buttons: buttonsMask,
              modifiers,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: startX + dx,
              y: startY + dy,
              button,
              buttons: 0,
              clickCount: 1,
              modifiers,
            });
            await sleep(80);
          };

          const dispatchClick = async (x: number, y: number) => {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x,
              y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x,
              y,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(80);
          };

          // 0. Simplified bottom-left dock & natural default mode
          const initial = await getSnapshot();
          expect(initial.hasLegacyModeButtons).toBe(false);
          expect(initial.marqueeTogglePressed).toBe('false');
          expect(initial.canvasMode).toBe('default');
          expect(initial.rootCursor).toBe('grab');
          expect(initial.stagePointerEvents).toBe('none');
          expect(initial.framePointerEvents).toBe('auto');
          expect(initial.emptyPt).not.toBeNull();

          // 1. Default mode: card titlebar drag, resize handle drag, and content interaction work without switching modes
          const initialT = parseTransform(initial.stageTransform);
          await dispatchDrag(initial.firstDragBarPt!.x, initial.firstDragBarPt!.y, 40, 40);

          const afterCardDrag = await getSnapshot();
          const afterCardDragT = parseTransform(afterCardDrag.stageTransform);
          expect(afterCardDragT.x).toBeCloseTo(initialT.x, 1);
          expect(afterCardDragT.y).toBeCloseTo(initialT.y, 1);
          expect(afterCardDrag.frames[0].styleLeft).toBe(snap20(initial.frames[0].styleLeft + 40));
          expect(afterCardDrag.frames[0].styleTop).toBe(snap20(initial.frames[0].styleTop + 40));

          await dispatchDrag(afterCardDrag.firstResizeHandlePt!.x, afterCardDrag.firstResizeHandlePt!.y, 40, 40);
          const afterResize = await getSnapshot();
          expect(afterResize.frames[0].contentW).toBe(snap20(afterCardDrag.frames[0].contentW + 40));
          expect(afterResize.frames[0].contentH).toBe(snap20(afterCardDrag.frames[0].contentH + 40));

          await dispatchDrag(afterResize.secondContentPt!.x, afterResize.secondContentPt!.y, 35, 25);
          const afterContentDrag = await getSnapshot();
          const afterContentDragT = parseTransform(afterContentDrag.stageTransform);
          expect(afterContentDragT.x).toBeCloseTo(afterCardDragT.x, 1);
          expect(afterContentDragT.y).toBeCloseTo(afterCardDragT.y, 1);

          // Install 每日工作简报 (interactive tabs, checklist, scrollable body) + 三列任务看板 (input typing in iframe)
          await page.evalJson(`document.querySelector('.canvas-add-card-btn')?.click()`);
          await sleep(120);
          const installedWatcher = await page.evalJson<boolean>(`(() => {
            const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
            const watcherBtn = rows
              .find((el) =>
                el.textContent?.includes('GitHub 研发巡检') || el.textContent?.includes('GitHub Dev Watcher'),
              )
              ?.querySelector('button');
            if (!watcherBtn) return false;
            watcherBtn.click();
            return true;
          })()`);
          expect(installedWatcher).toBe(true);
          const watcherReady = await page.waitFor<boolean>(
            `Boolean(document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] .schema-card-body') && !document.querySelector('.add-card-popover button:disabled'))`,
          );
          expect(watcherReady).toBe(true);

          const installedKanban = await page.evalJson<boolean>(`(() => {
            const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
            const kanbanBtn = rows
              .find((el) =>
                el.textContent?.includes('三列任务看板') || el.textContent?.includes('Mini Kanban Board'),
              )
              ?.querySelector('button');
            if (!kanbanBtn) return false;
            kanbanBtn.click();
            return true;
          })()`);
          expect(installedKanban).toBe(true);
          await page.evalJson(`document.querySelector('.canvas-add-card-btn')?.click()`);

          const extraCardsReady = await page.waitFor<boolean>(
            `Boolean(document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] .schema-card-body') && document.querySelector('[data-widget-id="com.pulsehub.mini-kanban"] iframe'))`,
          );
          expect(extraCardsReady).toBe(true);
          await sleep(250);

          // Test clicking tabs AND scrolling inside GitHub Dev Watcher without zooming canvas
          const watcherTabPt = await page.evalJson<{
            tabPt: { x: number; y: number } | null;
            tabSelectedBefore: string | null;
          }>(`(() => {
            const card = document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"]');
            const tabs = card ? Array.from(card.querySelectorAll('[role="tab"]')) : [];
            const secondTab = tabs[1];
            const tabRect = secondTab?.getBoundingClientRect();
            return {
              tabPt: tabRect ? { x: tabRect.left + tabRect.width / 2, y: tabRect.top + tabRect.height / 2 } : null,
              tabSelectedBefore: secondTab?.getAttribute('aria-selected') ?? null,
            };
          })()`);
          expect(watcherTabPt.tabPt).not.toBeNull();
          expect(watcherTabPt.tabSelectedBefore).toBe('false');
          await dispatchClick(watcherTabPt.tabPt!.x, watcherTabPt.tabPt!.y);
          const tabSelectedAfter = await page.evalJson<string | null>(
            `document.querySelectorAll('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]')[1]?.getAttribute('aria-selected') ?? null`,
          );
          expect(tabSelectedAfter).toBe('true');

          const watcherScrollInfo = await page.evalJson<{
            bodyPt: { x: number; y: number } | null;
            hasOverflow: boolean;
          }>(`(() => {
            const card = document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"]');
            const body = card?.querySelector('.schema-card-body');
            if (body && body.scrollHeight <= body.clientHeight + 20) {
              const content = card.querySelector('.widget-content');
              if (content) content.style.height = '180px';
            }
            const bodyRect = body?.getBoundingClientRect();
            return {
              bodyPt: bodyRect ? { x: bodyRect.left + bodyRect.width / 2, y: bodyRect.top + bodyRect.height / 2 } : null,
              hasOverflow: Boolean(body && body.scrollHeight > body.clientHeight + 1),
            };
          })()`);
          expect(watcherScrollInfo.hasOverflow).toBe(true);
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: watcherScrollInfo.bodyPt!.x,
            y: watcherScrollInfo.bodyPt!.y,
            deltaX: 0,
            deltaY: 120,
          });
          await sleep(80);
          const afterCardScroll = await page.evalJson<{ scrollTop: number; scale: string }>(`(() => {
            const body = document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] .schema-card-body');
            const stage = document.querySelector('.hybrid-canvas-stage');
            return { scrollTop: body?.scrollTop ?? 0, scale: stage?.style.transform ?? '' };
          })()`);
          expect(afterCardScroll.scrollTop).toBeGreaterThan(0);
          expect(parseTransform(afterCardScroll.scale).scale).toBeCloseTo(1, 3);

          // Click & type inside Mini Kanban iframe input (including Space!) without triggering canvas space-pan
          const kanbanRect = await page.evalJson<{
            left: number;
            top: number;
            pointerEvents: string;
          } | null>(`(() => {
            const iframe = document.querySelector('[data-widget-id="com.pulsehub.mini-kanban"] iframe');
            if (!iframe) return null;
            const r = iframe.getBoundingClientRect();
            return { left: r.left, top: r.top, pointerEvents: getComputedStyle(iframe).pointerEvents };
          })()`);
          expect(kanbanRect).not.toBeNull();
          expect(kanbanRect!.pointerEvents).toBe('auto');
          await dispatchClick(kanbanRect!.left + 140, kanbanRect!.top + 52);
          await page.cdp.send('Input.insertText', { text: 'Ship Issue 75' });
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(60);
          // Focus back to canvas root via empty space check — mode remained default while typing Space in card input
          const snapAfterTyping = await getSnapshot();
          expect(snapAfterTyping.canvasMode).toBe('default');

          // 2. Default mode: dragging empty canvas background directly pans (grabbing + anti-selection during drag)
          const emptyPt = snapAfterTyping.emptyPt!;
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: emptyPt.x,
            y: emptyPt.y,
            button: 'left',
            buttons: 1,
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: emptyPt.x + 70,
            y: emptyPt.y + 40,
            button: 'left',
            buttons: 1,
          });
          await sleep(40);
          const duringPan = await page.evalJson<{
            isPanning: boolean;
            bodyInteracting: boolean;
            bodyUserSelect: string;
            rootCursor: string;
          }>(`(() => {
            const root = document.querySelector('.hybrid-canvas-root');
            return {
              isPanning: root?.classList.contains('is-panning') ?? false,
              bodyInteracting: document.body.classList.contains('ph-canvas-interacting'),
              bodyUserSelect: getComputedStyle(document.body).userSelect,
              rootCursor: root ? getComputedStyle(root).cursor : '',
            };
          })()`);
          expect(duringPan.isPanning).toBe(true);
          expect(duringPan.bodyInteracting).toBe(true);
          expect(duringPan.bodyUserSelect).toBe('none');
          expect(duringPan.rootCursor).toBe('grabbing');

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: emptyPt.x + 130,
            y: emptyPt.y + 75,
            button: 'left',
            buttons: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: emptyPt.x + 130,
            y: emptyPt.y + 75,
            button: 'left',
            buttons: 0,
            clickCount: 1,
          });
          await sleep(80);

          const afterDefaultPan = await getSnapshot();
          const afterDefaultPanT = parseTransform(afterDefaultPan.stageTransform);
          expect(afterDefaultPanT.x).toBeCloseTo(afterContentDragT.x + 130, 1);
          expect(afterDefaultPanT.y).toBeCloseTo(afterContentDragT.y + 75, 1);
          expect(afterDefaultPanT.scale).toBeCloseTo(1, 3);

          // Zoom out with Ctrl+wheel (or trackpad pinch) over empty space and pan again at zoomed scale
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: afterDefaultPan.emptyPt!.x,
            y: afterDefaultPan.emptyPt!.y,
            modifiers: 2,
            deltaX: 0,
            deltaY: 120,
          });
          await sleep(80);
          const afterZoom = await getSnapshot();
          const afterZoomT = parseTransform(afterZoom.stageTransform);
          expect(afterZoomT.scale).toBeLessThan(1);

          await dispatchDrag(afterZoom.emptyPt!.x, afterZoom.emptyPt!.y, -90, 50);
          const afterZoomPan = await getSnapshot();
          const afterZoomPanT = parseTransform(afterZoomPan.stageTransform);
          expect(afterZoomPanT.scale).toBeCloseTo(afterZoomT.scale, 4);
          expect(afterZoomPanT.x).toBeCloseTo(afterZoomT.x - 90, 1);
          expect(afterZoomPanT.y).toBeCloseTo(afterZoomT.y + 50, 1);

          // Reset viewport for predictable card-bounding marquee coordinates
          await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
          await sleep(100);

          // 3. Shift + drag on empty background performs marquee multi-select and supports group drag; click clears
          const beforeShiftMarquee = await getSnapshot();
          const minLeft = Math.min(beforeShiftMarquee.frames[0].left, beforeShiftMarquee.frames[1].left);
          const minTop = Math.min(beforeShiftMarquee.frames[0].top, beforeShiftMarquee.frames[1].top);
          const maxRight = Math.max(beforeShiftMarquee.frames[0].right, beforeShiftMarquee.frames[1].right);
          const maxBottom = Math.max(beforeShiftMarquee.frames[0].bottom, beforeShiftMarquee.frames[1].bottom);

          const marqueeStartX = Math.max(20, minLeft - 24);
          const marqueeStartY = Math.max(66, minTop - 14);
          await dispatchDrag(
            marqueeStartX,
            marqueeStartY,
            maxRight - marqueeStartX - 20,
            maxBottom - marqueeStartY - 20,
            { modifiers: 8 },
          );

          const afterShiftMarquee = await getSnapshot();
          expect(afterShiftMarquee.frames[0].selected).toBe(true);
          expect(afterShiftMarquee.frames[1].selected).toBe(true);
          expect(afterShiftMarquee.selectionStatusText).toMatch(/已选|selected/i);
          expect(parseTransform(afterShiftMarquee.stageTransform).x).toBeCloseTo(0, 1);

          // Group drag selected cards via first card's titlebar
          const prev0 = afterShiftMarquee.frames[0];
          const prev1 = afterShiftMarquee.frames[1];
          await dispatchDrag(
            afterShiftMarquee.firstDragBarPt!.x,
            afterShiftMarquee.firstDragBarPt!.y,
            40,
            40,
          );
          const afterGroupDrag = await getSnapshot();
          expect(afterGroupDrag.frames[0].styleLeft).toBe(snap20(prev0.styleLeft + 40));
          expect(afterGroupDrag.frames[0].styleTop).toBe(snap20(prev0.styleTop + 40));
          expect(afterGroupDrag.frames[1].styleLeft).toBe(snap20(prev1.styleLeft + 40));
          expect(afterGroupDrag.frames[1].styleTop).toBe(snap20(prev1.styleTop + 40));

          // Single click on empty canvas clears multi-card selection
          await dispatchClick(afterGroupDrag.emptyPt!.x, afterGroupDrag.emptyPt!.y);
          const afterEmptyClick = await getSnapshot();
          expect(afterEmptyClick.frames.every((f) => !f.selected)).toBe(true);
          expect(afterEmptyClick.selectionStatusText).toBeNull();

          // 4. Optional "框选" toggle enables marquee without Shift; Esc exits marquee mode and clears selection
          await page.evalJson(`document.querySelector('[data-canvas-marquee-toggle="true"]')?.click()`);
          await sleep(60);
          const marqueeModeSnap = await getSnapshot();
          expect(marqueeModeSnap.marqueeTogglePressed).toBe('true');
          expect(marqueeModeSnap.canvasMode).toBe('marquee');
          expect(marqueeModeSnap.rootCursor).toBe('crosshair');

          const m2Left = Math.min(marqueeModeSnap.frames[0].left, marqueeModeSnap.frames[1].left);
          const m2Top = Math.min(marqueeModeSnap.frames[0].top, marqueeModeSnap.frames[1].top);
          const m2Right = Math.max(marqueeModeSnap.frames[0].right, marqueeModeSnap.frames[1].right);
          const m2Bottom = Math.max(marqueeModeSnap.frames[0].bottom, marqueeModeSnap.frames[1].bottom);
          const m2StartX = Math.max(20, m2Left - 24);
          const m2StartY = Math.max(66, m2Top - 14);
          await dispatchDrag(
            m2StartX,
            m2StartY,
            m2Right - m2StartX - 20,
            m2Bottom - m2StartY - 20,
          );

          const afterToggleMarquee = await getSnapshot();
          expect(afterToggleMarquee.frames[0].selected).toBe(true);
          expect(afterToggleMarquee.frames[1].selected).toBe(true);

          // Pressing Escape exits marquee mode AND clears selection
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
            nativeVirtualKeyCode: 27,
          });
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
            nativeVirtualKeyCode: 27,
          });
          await sleep(60);

          const afterEsc = await getSnapshot();
          expect(afterEsc.marqueeTogglePressed).toBe('false');
          expect(afterEsc.canvasMode).toBe('default');
          expect(afterEsc.frames.every((f) => !f.selected)).toBe(true);

          // 5. Space + drag (even started over an iframe card!) and middle-mouse drag over a card pan the canvas
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(40);
          const whileSpaceHeld = await getSnapshot();
          expect(whileSpaceHeld.canvasMode).toBe('space-pan');
          const beforeSpaceCardPanT = parseTransform(whileSpaceHeld.stageTransform);
          const kanbanBeforeSpace = whileSpaceHeld.frames.find((f) => f.id === 'com.pulsehub.mini-kanban')!;

          await dispatchDrag(kanbanBeforeSpace.left + 80, kanbanBeforeSpace.top + 80, 55, 35);
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
            nativeVirtualKeyCode: 32,
          });
          await sleep(40);

          const afterSpaceCardPan = await getSnapshot();
          const afterSpaceCardPanT = parseTransform(afterSpaceCardPan.stageTransform);
          const kanbanAfterSpace = afterSpaceCardPan.frames.find((f) => f.id === 'com.pulsehub.mini-kanban')!;
          expect(afterSpaceCardPan.canvasMode).toBe('default');
          expect(afterSpaceCardPanT.x).toBeCloseTo(beforeSpaceCardPanT.x + 55, 1);
          expect(afterSpaceCardPanT.y).toBeCloseTo(beforeSpaceCardPanT.y + 35, 1);
          expect(kanbanAfterSpace.styleLeft).toBe(kanbanBeforeSpace.styleLeft);
          expect(kanbanAfterSpace.styleTop).toBe(kanbanBeforeSpace.styleTop);

          // Middle-mouse drag started directly over a card pans without moving the card
          await dispatchDrag(
            afterSpaceCardPan.firstDragBarPt!.x,
            afterSpaceCardPan.firstDragBarPt!.y,
            -45,
            25,
            { button: 'middle' },
          );
          const afterMiddleCardPan = await getSnapshot();
          const afterMiddleCardPanT = parseTransform(afterMiddleCardPan.stageTransform);
          expect(afterMiddleCardPanT.x).toBeCloseTo(afterSpaceCardPanT.x - 45, 1);
          expect(afterMiddleCardPanT.y).toBeCloseTo(afterSpaceCardPanT.y + 25, 1);
          expect(afterMiddleCardPan.frames[0].styleLeft).toBe(afterSpaceCardPan.frames[0].styleLeft);
          expect(afterMiddleCardPan.frames[0].styleTop).toBe(afterSpaceCardPan.frames[0].styleTop);

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
