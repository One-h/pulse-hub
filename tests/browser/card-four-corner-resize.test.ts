import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

interface CardBoxSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  styleLeft: number;
  styleTop: number;
  contentW: number;
  contentH: number;
  pinned: boolean;
}

type Corner = 'nw' | 'ne' | 'sw' | 'se';

describe('L3: Four-Corner Card Resize on Canvas & Pinned Widget/ACP Cards (Issue #241)', () => {
  browserIt(
    'supports nw/ne/sw/se resizing with exact opposite-edge anchoring, min-size & pinned safe-inset clamping, persistence, anti-misclick header protection, and edge-adapted disable',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const ready = await page.waitFor<boolean>(
            `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]').length >= 2)`,
          );
          expect(ready).toBe(true);

          // 1. Spawn an ACP session card via language-agnostic selectors so both Widget & ACP cards are tested
          const acpId = await page.evalJson<string>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const setVal = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            document.querySelector('.canvas-add-card-btn').click();
            await delay(100);
            setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/four-corner-agent');
            document.querySelector('.add-card-acp-section button[type="submit"]').click();
            await delay(160);
            const card = document.querySelector('.acp-session-card[data-session-id]');
            return card ? card.getAttribute('data-session-id') : '';
          })()`);
          expect(acpId).not.toBe('');

          const widgetIds = await page.evalJson<string[]>(
            `Array.from(document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]')).map((el) => el.getAttribute('data-widget-id'))`,
          );
          expect(widgetIds.length).toBeGreaterThanOrEqual(2);
          const widgetId = widgetIds[0];

          const cardSelector = (id: string, kind: 'widget' | 'session') =>
            kind === 'widget'
              ? `.widget-frame[data-widget-id="${id}"]`
              : `.widget-frame[data-session-id="${id}"]`;

          const getCardBox = (id: string, kind: 'widget' | 'session'): Promise<CardBoxSnapshot> =>
            page.evalJson<CardBoxSnapshot>(`(() => {
              const el = document.querySelector(${JSON.stringify(cardSelector(id, kind))});
              const r = el.getBoundingClientRect();
              const content = el.querySelector('.widget-content');
              return {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
                styleLeft: parseFloat(el.style.left || '0'),
                styleTop: parseFloat(el.style.top || '0'),
                contentW: content ? parseFloat(content.style.width || '0') : 0,
                contentH: content ? parseFloat(content.style.height || '0') : 0,
                pinned: el.getAttribute('data-pinned') === 'true',
              };
            })()`);

          const getCornerCenter = (
            id: string,
            kind: 'widget' | 'session',
            corner: Corner,
          ): Promise<{ x: number; y: number; cursor: string; hitMatches: boolean }> =>
            page.evalJson(`(() => {
              const card = document.querySelector(${JSON.stringify(cardSelector(id, kind))});
              const handle = card.querySelector('[data-resize-corner="${corner}"]');
              const r = handle.getBoundingClientRect();
              const x = r.left + r.width / 2;
              const y = r.top + r.height / 2;
              const topEl = document.elementFromPoint(x, y);
              return {
                x,
                y,
                cursor: getComputedStyle(handle).cursor,
                hitMatches: topEl === handle,
              };
            })()`);

          const dragCorner = async (
            id: string,
            kind: 'widget' | 'session',
            corner: Corner,
            dx: number,
            dy: number,
          ) => {
            const pt = await getCornerCenter(id, kind, corner);
            expect(pt.hitMatches).toBe(true);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: pt.x,
              y: pt.y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: pt.x + dx / 2,
              y: pt.y + dy / 2,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: pt.x + dx,
              y: pt.y + dy,
              button: 'left',
              buttons: 1,
            });
            await sleep(70);
            const midState = await page.evalJson<{
              isResizing: boolean;
              pillCorner: string | null;
              pillText: string | null;
              bodyCursorClass: boolean;
            }>(`(() => {
              const card = document.querySelector(${JSON.stringify(cardSelector(id, kind))});
              const pill = card.querySelector('.widget-resize-pill');
              const expectedClass = ${JSON.stringify(
                corner === 'nw' || corner === 'se'
                  ? 'ph-card-resizing-nwse'
                  : 'ph-card-resizing-nesw',
              )};
              return {
                isResizing: card.classList.contains('widget-frame-resizing'),
                pillCorner: pill?.getAttribute('data-resize-corner') ?? null,
                pillText: pill?.textContent?.trim() ?? null,
                bodyCursorClass: document.body.classList.contains(expectedClass),
              };
            })()`);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: pt.x + dx,
              y: pt.y + dy,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(160);
            return midState;
          };

          // 2. Verify all 4 handles exist with expected cursors and non-se handles stay visually hidden at rest
          for (const [id, kind] of [
            [widgetId, 'widget'],
            [acpId, 'session'],
          ] as const) {
            const handleCheck = await page.evalJson<{
              corners: string[];
              cursors: Record<string, string>;
              restOpacities: Record<string, number>;
            }>(`(() => {
              const card = document.querySelector(${JSON.stringify(cardSelector(id, kind))});
              const handles = Array.from(card.querySelectorAll('.widget-resize-handle'));
              const cursors = {};
              const restOpacities = {};
              for (const h of handles) {
                const c = h.getAttribute('data-resize-corner');
                cursors[c] = getComputedStyle(h).cursor;
                restOpacities[c] = parseFloat(getComputedStyle(h, '::after').opacity || '0');
              }
              return {
                corners: handles.map((h) => h.getAttribute('data-resize-corner')),
                cursors,
                restOpacities,
              };
            })()`);
            expect(handleCheck.corners).toEqual(['se', 'nw', 'ne', 'sw']);
            expect(handleCheck.cursors).toEqual({
              se: 'nwse-resize',
              nw: 'nwse-resize',
              ne: 'nesw-resize',
              sw: 'nesw-resize',
            });
            expect(handleCheck.restOpacities.nw).toBe(0);
            expect(handleCheck.restOpacities.ne).toBe(0);
            expect(handleCheck.restOpacities.sw).toBe(0);
          }

          // Move widget card to roomy center so all 4 corners can expand comfortably
          const initialWidget = await getCardBox(widgetId, 'widget');
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: initialWidget.left + 80,
            y: initialWidget.top + 15,
            button: 'left',
            buttons: 1,
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: initialWidget.left + 80 + 180,
            y: initialWidget.top + 15 + 120,
            button: 'left',
            buttons: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: initialWidget.left + 80 + 180,
            y: initialWidget.top + 15 + 120,
            button: 'left',
            buttons: 0,
            clickCount: 1,
          });
          await sleep(220);

          // 3. Unpinned Widget card: test all 4 corners (nw, ne, sw, se) + exact opposite-edge anchoring
          const beforeNw = await getCardBox(widgetId, 'widget');
          const nwMid = await dragCorner(widgetId, 'widget', 'nw', -40, -40);
          expect(nwMid.isResizing).toBe(true);
          expect(nwMid.pillCorner).toBe('nw');
          expect(nwMid.bodyCursorClass).toBe(true);
          const afterNw = await getCardBox(widgetId, 'widget');
          expect(afterNw.contentW).toBe(beforeNw.contentW + 40);
          expect(afterNw.contentH).toBe(beforeNw.contentH + 40);
          expect(afterNw.styleLeft).toBe(beforeNw.styleLeft - 40);
          expect(afterNw.styleTop).toBe(beforeNw.styleTop - 40);
          expect(Math.abs(afterNw.right - beforeNw.right)).toBeLessThan(1.5);
          expect(Math.abs(afterNw.bottom - beforeNw.bottom)).toBeLessThan(1.5);

          const neMid = await dragCorner(widgetId, 'widget', 'ne', 40, -20);
          expect(neMid.pillCorner).toBe('ne');
          expect(neMid.bodyCursorClass).toBe(true);
          const afterNe = await getCardBox(widgetId, 'widget');
          expect(afterNe.contentW).toBe(afterNw.contentW + 40);
          expect(afterNe.contentH).toBe(afterNw.contentH + 20);
          expect(afterNe.styleLeft).toBe(afterNw.styleLeft);
          expect(afterNe.styleTop).toBe(afterNw.styleTop - 20);
          expect(Math.abs(afterNe.left - afterNw.left)).toBeLessThan(1.5);
          expect(Math.abs(afterNe.bottom - afterNw.bottom)).toBeLessThan(1.5);

          const swMid = await dragCorner(widgetId, 'widget', 'sw', -40, 40);
          expect(swMid.pillCorner).toBe('sw');
          const afterSw = await getCardBox(widgetId, 'widget');
          expect(afterSw.contentW).toBe(afterNe.contentW + 40);
          expect(afterSw.contentH).toBe(afterNe.contentH + 40);
          expect(afterSw.styleLeft).toBe(afterNe.styleLeft - 40);
          expect(afterSw.styleTop).toBe(afterNe.styleTop);
          expect(Math.abs(afterSw.right - afterNe.right)).toBeLessThan(1.5);
          expect(Math.abs(afterSw.top - afterNe.top)).toBeLessThan(1.5);

          const seMid = await dragCorner(widgetId, 'widget', 'se', 20, 20);
          expect(seMid.pillCorner).toBe('se');
          const afterSe = await getCardBox(widgetId, 'widget');
          expect(afterSe.contentW).toBe(afterSw.contentW + 20);
          expect(afterSe.contentH).toBe(afterSw.contentH + 20);
          expect(Math.abs(afterSe.left - afterSw.left)).toBeLessThan(1.5);
          expect(Math.abs(afterSe.top - afterSw.top)).toBeLessThan(1.5);

          // 4. Min-size clamp on nw: drag far down-right -> stops at 220x140 with right & bottom strictly anchored
          await dragCorner(widgetId, 'widget', 'nw', 900, 900);
          const afterMinClamp = await getCardBox(widgetId, 'widget');
          expect(afterMinClamp.contentW).toBe(220);
          expect(afterMinClamp.contentH).toBe(140);
          expect(Math.abs(afterMinClamp.right - afterSe.right)).toBeLessThan(1.5);
          expect(Math.abs(afterMinClamp.bottom - afterSe.bottom)).toBeLessThan(1.5);

          // Resize back up via sw so card is comfortably sized, then verify persistence across reload
          await dragCorner(widgetId, 'widget', 'sw', -120, 80);
          const beforeReloadWidget = await getCardBox(widgetId, 'widget');

          // 5. Unpinned ACP session card: resize via nw and ne
          const acpBefore = await getCardBox(acpId, 'session');
          await dragCorner(acpId, 'session', 'nw', -40, -40);
          const acpAfterNw = await getCardBox(acpId, 'session');
          expect(acpAfterNw.contentW).toBe(acpBefore.contentW + 40);
          expect(acpAfterNw.contentH).toBe(acpBefore.contentH + 40);
          expect(Math.abs(acpAfterNw.right - acpBefore.right)).toBeLessThan(1.5);
          expect(Math.abs(acpAfterNw.bottom - acpBefore.bottom)).toBeLessThan(1.5);

          // 6. Anti-misclick verification: header title drag & all header action buttons are never blocked by nw/ne
          const hitAudit = await page.evalJson<{
            widgetTitleSafe: boolean;
            widgetButtonsAllSafe: boolean;
            acpHeaderSafe: boolean;
            acpButtonsAllSafe: boolean;
          }>(`(() => {
            const checkButtons = (card) => {
              const btns = Array.from(card.querySelectorAll('.widget-bar-actions button, .widget-bar-actions a'));
              return btns.length > 0 && btns.every((btn) => {
                const r = btn.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) return true;
                const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return el === btn || btn.contains(el);
              });
            };
            const wCard = document.querySelector(${JSON.stringify(cardSelector(widgetId, 'widget'))});
            const wTitle = wCard.querySelector('.widget-bar-title');
            const wTitleRect = wTitle.getBoundingClientRect();
            const wTitleHit = document.elementFromPoint(wTitleRect.left + 8, wTitleRect.top + wTitleRect.height / 2);

            const aCard = document.querySelector(${JSON.stringify(cardSelector(acpId, 'session'))});
            const aMeta = aCard.querySelector('.acp-header-meta');
            const aMetaRect = aMeta.getBoundingClientRect();
            const aMetaHit = document.elementFromPoint(aMetaRect.left + 8, aMetaRect.top + aMetaRect.height / 2);

            return {
              widgetTitleSafe: Boolean(wTitleHit && !wTitleHit.classList.contains('widget-resize-handle')),
              widgetButtonsAllSafe: checkButtons(wCard),
              acpHeaderSafe: Boolean(aMetaHit && !aMetaHit.classList.contains('widget-resize-handle')),
              acpButtonsAllSafe: checkButtons(aCard),
            };
          })()`);
          expect(hitAudit).toEqual({
            widgetTitleSafe: true,
            widgetButtonsAllSafe: true,
            acpHeaderSafe: true,
            acpButtonsAllSafe: true,
          });

          // 7. Pin widget card by actually clicking its top-right pin button via real CDP mouse click (proves ne does not steal button clicks!)
          const pinBtnCenter = await page.evalJson<{ x: number; y: number }>(`(() => {
            const btn = document.querySelector('[data-pin-btn="' + ${JSON.stringify(widgetId)} + '"]');
            const r = btn.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          })()`);
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: pinBtnCenter.x,
            y: pinBtnCenter.y,
            button: 'left',
            buttons: 1,
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: pinBtnCenter.x,
            y: pinBtnCenter.y,
            button: 'left',
            buttons: 0,
            clickCount: 1,
          });
          await sleep(140);

          const pinnedBox = await getCardBox(widgetId, 'widget');
          expect(pinnedBox.pinned).toBe(true);

          // Zoom canvas in to verify pinned 4-corner resize stays 1:1 viewport pixels
          await page.evalJson(`document.querySelector('[data-testid="canvas-zoom-in-btn"]').click()`);
          await sleep(100);

          // Pinned nw drag far top-left -> clamps inside safe.left & hudDock.bottom while anchoring right & bottom!
          const dockBounds = await page.evalJson<{ hudBottom: number; bottomDockTop: number }>(`(() => ({
            hudBottom: document.querySelector('.hud-dock').getBoundingClientRect().bottom,
            bottomDockTop: document.querySelector('.bottom-dock').getBoundingClientRect().top,
          }))()`);
          await dragCorner(widgetId, 'widget', 'nw', -1200, -1200);
          const pinnedAfterNwClamp = await getCardBox(widgetId, 'widget');
          expect(pinnedAfterNwClamp.left).toBeGreaterThanOrEqual(16);
          expect(pinnedAfterNwClamp.top).toBeGreaterThanOrEqual(Math.floor(dockBounds.hudBottom));
          expect(Math.abs(pinnedAfterNwClamp.right - pinnedBox.right)).toBeLessThan(1.5);
          expect(Math.abs(pinnedAfterNwClamp.bottom - pinnedBox.bottom)).toBeLessThan(1.5);

          // Pinned se drag far bottom-right -> clamps inside vpW - safe.right & bottomDock.top while anchoring left & top!
          await dragCorner(widgetId, 'widget', 'se', 1500, 1500);
          const pinnedAfterSeClamp = await getCardBox(widgetId, 'widget');
          expect(pinnedAfterSeClamp.right).toBeLessThanOrEqual(1280 - 16 + 1);
          expect(pinnedAfterSeClamp.bottom).toBeLessThanOrEqual(
            Math.ceil(dockBounds.bottomDockTop) + 1,
          );
          expect(Math.abs(pinnedAfterSeClamp.left - pinnedAfterNwClamp.left)).toBeLessThan(1.5);
          expect(Math.abs(pinnedAfterSeClamp.top - pinnedAfterNwClamp.top)).toBeLessThan(1.5);

          // Shrink pinned card cleanly from ne & sw and verify reload persistence
          await dragCorner(widgetId, 'widget', 'ne', -300, 160);
          const pinnedAfterNe = await getCardBox(widgetId, 'widget');
          expect(Math.abs(pinnedAfterNe.left - pinnedAfterSeClamp.left)).toBeLessThan(1.5);
          expect(Math.abs(pinnedAfterNe.bottom - pinnedAfterSeClamp.bottom)).toBeLessThan(1.5);

          await dragCorner(widgetId, 'widget', 'sw', 140, -100);
          const pinnedFinal = await getCardBox(widgetId, 'widget');
          expect(Math.abs(pinnedFinal.right - pinnedAfterNe.right)).toBeLessThan(1.5);
          expect(Math.abs(pinnedFinal.top - pinnedAfterNe.top)).toBeLessThan(1.5);

          // Reload and verify both pinned widget & unpinned ACP card persisted their resized coordinates
          await page.reload({ waitAfterLoadMs: 700 });
          const pinnedReloaded = await getCardBox(widgetId, 'widget');
          const acpReloaded = await getCardBox(acpId, 'session');
          expect(pinnedReloaded.pinned).toBe(true);
          expect(pinnedReloaded.contentW).toBe(pinnedFinal.contentW);
          expect(pinnedReloaded.contentH).toBe(pinnedFinal.contentH);
          expect(Math.abs(pinnedReloaded.left - pinnedFinal.left)).toBeLessThan(2);
          expect(Math.abs(pinnedReloaded.top - pinnedFinal.top)).toBeLessThan(2);
          expect(acpReloaded.contentW).toBe(acpAfterNw.contentW);
          expect(acpReloaded.contentH).toBe(acpAfterNw.contentH);
          expect(beforeReloadWidget.contentW).toBeGreaterThan(220);

          // 8. Edge-adapted mode disables all 4 resize handles
          await page.evalJson(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-settings-trigger"]').click();
            await delay(120);
            document.querySelector('[data-testid="settings-tab-desktop"]').click();
            await delay(120);
            document.querySelector('[data-edge-slot="left"] .edge-test-btn').click();
            await delay(320);
          })()`);

          const edgeHandlesDisabled = await page.evalJson<{
            edgeAdapted: string | null;
            allHidden: boolean;
          }>(`(() => {
            const root = document.querySelector('.hybrid-canvas-root');
            const handles = Array.from(document.querySelectorAll('.widget-resize-handle'));
            return {
              edgeAdapted: root?.getAttribute('data-edge-adapted') ?? null,
              allHidden: handles.length > 0 && handles.every((h) => getComputedStyle(h).display === 'none'),
            };
          })()`);
          expect(edgeHandlesDisabled).toEqual({
            edgeAdapted: 'true',
            allHidden: true,
          });

          expect(page.errors).toEqual([]);
        });
      });
    },
    60_000,
  );
});
