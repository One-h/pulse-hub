import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer, type HeadlessPageSession } from '../helpers/headlessChrome';
import { buildSampleHitlSnapshot } from '../helpers/hitlSampleSnapshot';

interface Point {
  x: number;
  y: number;
}

async function clickAt(page: HeadlessPageSession, pt: Point, holdMs = 35): Promise<void> {
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: pt.x,
    y: pt.y,
    button: 'none',
  });
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: pt.x,
    y: pt.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  if (holdMs > 0) {
    await sleep(holdMs);
  }
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: pt.x,
    y: pt.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(140);
}

async function pressEscape(page: HeadlessPageSession): Promise<void> {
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
  await sleep(140);
}

async function getElementCenter(page: HeadlessPageSession, selector: string): Promise<Point> {
  const pt = await page.evalJson<Point | null>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!pt) {
    throw new Error(`Element not found or invisible: ${selector}`);
  }
  return pt;
}

async function getDrawerState(
  page: HeadlessPageSession,
): Promise<{ notifOpen: boolean; hitlOpen: boolean }> {
  return page.evalJson<{ notifOpen: boolean; hitlOpen: boolean }>(`(() => ({
    notifOpen: Boolean(document.querySelector('[data-testid="notification-center-drawer"]')),
    hitlOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
  }))()`);
}

async function findVisibleBlankCanvasPoint(page: HeadlessPageSession): Promise<Point> {
  const pt = await page.evalJson<Point | null>(`(() => {
    const root = document.querySelector('.hybrid-canvas-root');
    if (!root) return null;
    for (let y = 140; y <= 660; y += 24) {
      for (let x = 40; x <= 740; x += 24) {
        const hit = document.elementFromPoint(x, y);
        if (hit === root) {
          return { x, y };
        }
      }
    }
    return null;
  })()`);
  if (!pt) {
    throw new Error('Could not find blank canvas point outside overlays and cards');
  }
  return pt;
}

describe('Issue #170: Outside Click & Escape Dismiss for Notification Center and HITL Tray', () => {
  browserIt(
    'dismisses NotificationCenterDrawer and HitlTray on blank canvas, stopPropagation widget/ACP cards, bottom dock, self-toggle without race, smooth mutual switch, modal exemption, and Escape with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // Seed notification history + a left-side ACP session card (calls stopPropagation on pointerdown)
            await page.evalJson(`(() => {
              const now = Date.now();
              localStorage.setItem('pulse-hub:preview:notifications-seeded', '1');
              localStorage.setItem('pulse-hub:preview:notification-history', JSON.stringify([
                {
                  id: 'od-unread-1',
                  ruleId: 'preview-rule-1',
                  ruleName: 'Alert Rule',
                  topic: 'system.pulse',
                  title: 'High CPU',
                  body: 'CPU threshold exceeded',
                  highlightWidgetId: null,
                  summonEdge: null,
                  payloadPreview: null,
                  read: false,
                  isTest: false,
                  firedAt: now - 10000,
                },
                {
                  id: 'od-read-2',
                  ruleId: 'preview-rule-1',
                  ruleName: 'Alert Rule',
                  topic: 'system.pulse',
                  title: 'CPU Normal',
                  body: 'Back to normal',
                  highlightWidgetId: null,
                  summonEdge: null,
                  payloadPreview: null,
                  read: true,
                  isTest: false,
                  firedAt: now - 60000,
                }
              ]));
              localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify([
                {
                  sessionId: 'acp-outside-target',
                  canvasId: 'default',
                  title: 'Outside Click ACP Card',
                  engine: 'claude',
                  cwd: '/tmp/outside-dismiss',
                  archived: false,
                  x: 60,
                  y: 380,
                  w: 360,
                  h: 260,
                  visible: true,
                  zIndex: 8,
                  pinned: false,
                  status: 'idle',
                  timeline: [],
                  archivedAt: null,
                  createdAt: now - 5000,
                  updatedAt: now - 5000,
                }
              ]));
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 800 });

            // Ensure both a widget card and the seeded ACP session card are mounted
            const ready = await page.waitFor<boolean>(
              `Boolean(document.querySelector('.widget-frame') && document.querySelector('.acp-session-card[data-session-id="acp-outside-target"]'))`,
              6000,
            );
            expect(ready).toBe(true);

            // Inject non-attention HITL snapshot so HitlTray starts closed but has rich interactive content when opened
            const sampleHitl = buildSampleHitlSnapshot();
            const quietHitl = {
              ...sampleHitl,
              hasAttention: false,
              pendingAsks: (sampleHitl.pendingAsks ?? []).map((ask) => ({
                ...ask,
                urgency: 'normal' as const,
              })),
              ephemeralCards: (sampleHitl.ephemeralCards ?? []).map((card) => ({
                ...card,
                urgency: 'normal' as const,
              })),
            };
            await page.evalJson(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-hitl', { detail: ${JSON.stringify(quietHitl)} }));
              return true;
            })()`);
            await sleep(120);

            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            const notifTriggerPt = await getElementCenter(page, '[data-testid="hud-notifications-trigger"]');
            const hitlTriggerPt = await getElementCenter(page, '[data-testid="hud-hitl-trigger"]');
            const blankCanvasPt = await findVisibleBlankCanvasPoint(page);

            // Pick a visible widget card drag-bar (calls e.stopPropagation() on pointerdown) on the left side
            // so it is never covered by right-aligned drawers (right: 16px, width: 432px).
            const widgetCardPt = await page.evalJson<Point | null>(`(() => {
              const frames = Array.from(document.querySelectorAll('.widget-frame:not(.acp-session-card)'));
              for (const frame of frames) {
                const title = frame.querySelector('.widget-bar-title');
                const r = title?.getBoundingClientRect();
                if (r && r.width > 10 && r.height > 10 && r.left >= 20 && r.right < 780 && r.top >= 70) {
                  return { x: Math.round(r.left + Math.min(24, r.width / 2)), y: Math.round(r.top + r.height / 2) };
                }
              }
              return null;
            })()`);
            expect(widgetCardPt).not.toBeNull();

            // Pick the ACP session card cwd-bar right area (calls e.stopPropagation() on pointerdown without opening modals)
            const acpCardPt = await page.evalJson<Point | null>(`(() => {
              const bar = document.querySelector('.acp-session-card[data-session-id="acp-outside-target"] [data-testid="acp-card-cwd-bar"]');
              const r = bar?.getBoundingClientRect();
              if (!r || r.width <= 0 || r.height <= 0) return null;
              return { x: Math.round(r.right - 10), y: Math.round(r.top + r.height / 2) };
            })()`);
            expect(acpCardPt).not.toBeNull();

            // Pick a non-destructive point inside .bottom-dock (left capsule area, stops pointerdown propagation)
            const bottomDockPt = await page.evalJson<Point | null>(`(() => {
              const dock = document.querySelector('.bottom-dock');
              const r = dock?.getBoundingClientRect();
              if (!r || r.width <= 0 || r.height <= 0) return null;
              // Find a point inside .bottom-dock that is not a button (or fallback to active canvas tab)
              for (let x = Math.round(r.left + 8); x < Math.round(r.right - 8); x += 12) {
                const y = Math.round(r.top + r.height / 2);
                const el = document.elementFromPoint(x, y);
                if (el && el.closest('.bottom-dock') && !el.closest('button')) {
                  return { x, y };
                }
              }
              const activeTab = dock.querySelector('.canvas-tab.active');
              const tr = activeTab?.getBoundingClientRect();
              return tr ? { x: Math.round(tr.left + tr.width / 2), y: Math.round(tr.top + tr.height / 2) } : null;
            })()`);
            expect(bottomDockPt).not.toBeNull();

            // === 1. NotificationCenterDrawer ===
            // Open via real pointer click on HUD trigger
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });

            // Clicking internal controls (tabs + filters) must NOT dismiss drawer
            await clickAt(page, await getElementCenter(page, '[data-testid="notif-center-tab-routing"]'));
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="notif-routing-history-box"]'))`,
              ),
            ).toBe(true);

            await clickAt(page, await getElementCenter(page, '[data-testid="notif-center-tab-history"]'));
            await clickAt(page, await getElementCenter(page, '[data-testid="notif-filter-unread"]'));
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            expect(
              await page.evalJson<string | null>(
                `document.querySelector('[data-testid="notif-filter-unread"]')?.getAttribute('aria-pressed') ?? null`,
              ),
            ).toBe('true');

            // Clicking own HUD trigger closes cleanly without pointerdown-close + click-reopen race
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking blank canvas dismisses NotificationCenterDrawer
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            await clickAt(page, blankCanvasPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking inside a widget card area calling e.stopPropagation() still dismisses via capture phase
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            await clickAt(page, widgetCardPt!);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking inside an ACP session card bar calling e.stopPropagation() still dismisses via capture phase
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            await clickAt(page, acpCardPt!);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking bottom dock (which also stops pointerdown propagation) dismisses drawer
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });
            await clickAt(page, bottomDockPt!);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // === 2. Smooth Mutual Switch (Notifications -> HITL) with zero flicker between pointerdown and click ===
            await clickAt(page, notifTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: hitlTriggerPt.x,
              y: hitlTriggerPt.y,
              button: 'none',
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: hitlTriggerPt.x,
              y: hitlTriggerPt.y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await sleep(60);
            // Still open during mouse press -> no blank frame flicker before click switches cleanly
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: hitlTriggerPt.x,
              y: hitlTriggerPt.y,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(140);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });

            // === 3. HitlTray ===
            // Clicking inside HitlTray (comment input) must NOT dismiss tray
            const commentInputPt = await getElementCenter(
              page,
              '[data-testid="hitl-ask-ask-choice-1"] .hitl-comment-input',
            );
            await clickAt(page, commentInputPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });

            // Clicking own HUD trigger closes cleanly without reopen race
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking blank canvas dismisses HitlTray
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await clickAt(page, blankCanvasPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking widget card (stopPropagation) dismisses HitlTray
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await clickAt(page, widgetCardPt!);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Clicking ACP session card (stopPropagation) dismisses HitlTray
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await clickAt(page, acpCardPt!);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // Smooth reverse mutual switch (HITL -> Notifications) without blank flash
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: notifTriggerPt.x,
              y: notifTriggerPt.y,
              button: 'none',
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: notifTriggerPt.x,
              y: notifTriggerPt.y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await sleep(60);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: notifTriggerPt.x,
              y: notifTriggerPt.y,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(140);
            expect(await getDrawerState(page)).toEqual({ notifOpen: true, hitlOpen: false });

            // Switch back to HitlTray and verify Escape closes it
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });
            await pressEscape(page);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            // === 4. Higher-layer .modal-backdrop exemption (both pointerdown and Escape) ===
            await clickAt(page, hitlTriggerPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });

            // Mount a mock higher-layer .modal-backdrop overlay and verify neither clicking it nor Escape dismisses HitlTray
            await page.evalJson(`(() => {
              const backdrop = document.createElement('div');
              backdrop.className = 'modal-backdrop';
              backdrop.setAttribute('data-testid', 'test-modal-backdrop');
              backdrop.style.cssText = 'position:fixed;inset:0;z-index:260;display:flex;align-items:center;justify-content:center;';
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.setAttribute('data-testid', 'test-modal-inner-btn');
              btn.style.cssText = 'width:120px;height:40px;';
              backdrop.appendChild(btn);
              document.body.appendChild(backdrop);
              return true;
            })()`);

            const modalBtnPt = await getElementCenter(page, '[data-testid="test-modal-inner-btn"]');
            await clickAt(page, modalBtnPt);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });

            await pressEscape(page);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: true });

            // Remove modal backdrop -> Escape now dismisses HitlTray cleanly
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="test-modal-backdrop"]')?.remove();
              return true;
            })()`);
            await pressEscape(page);
            expect(await getDrawerState(page)).toEqual({ notifOpen: false, hitlOpen: false });

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
