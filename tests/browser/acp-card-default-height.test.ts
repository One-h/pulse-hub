import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('Issue #156: Default 440px ACP Card Height, Dynamic Slot Step & Auto-Layout Browser E2E', () => {
  browserIt(
    'creates 440px-tall ACP cards by default, wraps consecutive cards without overlap or voids, preserves legacy 280px cards, and passes auto-layout + fit-to-view with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            // Seed one legacy persisted 280px ACP card on default canvas to prove existing heights are never overwritten
            await page.evalJson(`(() => {
              const legacy = [{
                sessionId: 'acp-legacy-280',
                canvasId: 'default',
                title: 'Legacy 280px Card',
                engine: 'claude',
                cwd: '/tmp/workspace/legacy-repo',
                archived: false,
                x: 60,
                y: 420,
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
              }];
              window.localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(legacy));
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // Confirm legacy card keeps its 280px content height (312px outer rendered box)
            const legacyCheck = await page.evalJson<{
              renderedBox: string | null;
              contentHeight: number;
            }>(`(() => {
              const card = document.querySelector('.acp-session-card[data-session-id="acp-legacy-280"]');
              const body = card?.querySelector('.widget-content');
              return {
                renderedBox: card?.getAttribute('data-rendered-box') ?? null,
                contentHeight: body ? parseFloat(getComputedStyle(body).height || '0') : 0,
              };
            })()`);
            expect(legacyCheck.renderedBox).toBe('60,420,362,312');
            expect(legacyCheck.contentHeight).toBeCloseTo(280, 0);

            // Create a fresh empty canvas tab to verify 4 consecutive newly created ACP cards
            await page.evalJson(`(() => {
              document.querySelector('.canvas-add-tab-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const input = document.querySelector('.canvas-inline-input');
                  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                  setter.call(input, 'ACP 440 Test');
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  document.querySelector('.canvas-inline-submit').click();
                  setTimeout(() => resolve(true), 140);
                }, 60);
              });
            })()`);

            const createCard = async (cwd: string, engineLabel?: string) => {
              await page.evalJson(`(() => {
                const setVal = (el, val) => {
                  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                  setter.call(el, val);
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                };
                document.querySelector('.canvas-add-card-btn').click();
                return new Promise((resolve) => {
                  setTimeout(() => {
                    const targetEngine = ${JSON.stringify(engineLabel ?? '')};
                    if (targetEngine) {
                      const chips = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                      const chip = chips.find((el) => el.textContent && el.textContent.includes(targetEngine));
                      if (chip) chip.click();
                    }
                    const cwdInput = document.querySelector(
                      '[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]',
                    );
                    setVal(cwdInput, ${JSON.stringify(cwd)});
                    document.querySelector('.add-card-acp-section button[type="submit"]').click();
                    setTimeout(() => resolve(true), 120);
                  }, 70);
                });
              })()`);
            };

            await createCard('/tmp/projects/alpha', 'Claude');
            await createCard('/tmp/projects/beta', 'Codex');
            await createCard('/tmp/projects/gamma', 'AGY');
            await createCard('/tmp/projects/delta', 'OpenCode');

            const cardsAfterCreate = await page.evalJson<
              Array<{
                id: string;
                x: number;
                y: number;
                renderedBox: string | null;
                rectHeight: number;
                contentHeight: number;
              }>
            >(`(() => {
              return Array.from(
                document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]'),
              ).map((el) => {
                const r = el.getBoundingClientRect();
                const body = el.querySelector('.widget-content');
                return {
                  id: el.getAttribute('data-session-id') || '',
                  x: parseFloat(el.style.left || '0'),
                  y: parseFloat(el.style.top || '0'),
                  renderedBox: el.getAttribute('data-rendered-box'),
                  rectHeight: Math.round(r.height),
                  contentHeight: body ? Math.round(body.getBoundingClientRect().height) : 0,
                };
              });
            })()`);

            expect(cardsAfterCreate).toHaveLength(4);
            expect(cardsAfterCreate.map((c) => [c.x, c.y])).toEqual([
              [60, 80],
              [460, 80],
              [860, 80],
              [60, 580],
            ]);
            for (const c of cardsAfterCreate) {
              expect(c.renderedBox).toBe(`${c.x},${c.y},362,472`);
              expect(c.contentHeight).toBe(440);
              expect(c.rectHeight).toBe(472);
            }

            // Trigger Grid auto-layout and then Fit to View
            await page.evalJson(`(() => {
              document.querySelector('.layout-menu-trigger').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const items = document.querySelectorAll('[role="menuitemradio"].layout-menu-item');
                  items[0].click();
                  setTimeout(() => resolve(true), 340);
                }, 60);
              });
            })()`);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-fit-view-btn"]').click();
              return true;
            })()`);
            await sleep(340);

            const afterFit = await page.evalJson<{
              winW: number;
              winH: number;
              cards: Array<{
                id: string;
                left: number;
                top: number;
                right: number;
                bottom: number;
                renderedBox: string | null;
              }>;
            }>(`(() => {
              return {
                winW: window.innerWidth,
                winH: window.innerHeight,
                cards: Array.from(
                  document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]'),
                ).map((el) => {
                  const r = el.getBoundingClientRect();
                  return {
                    id: el.getAttribute('data-session-id') || '',
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    renderedBox: el.getAttribute('data-rendered-box'),
                  };
                }),
              };
            })()`);

            expect(afterFit.cards).toHaveLength(4);
            for (const card of afterFit.cards) {
              expect(card.renderedBox).toMatch(/,362,472$/);
              expect(card.left).toBeGreaterThanOrEqual(0);
              expect(card.top).toBeGreaterThanOrEqual(30);
              expect(card.right).toBeLessThanOrEqual(afterFit.winW);
              expect(card.bottom).toBeLessThanOrEqual(afterFit.winH);
            }
            for (let i = 0; i < afterFit.cards.length; i += 1) {
              for (let j = i + 1; j < afterFit.cards.length; j += 1) {
                const a = afterFit.cards[i];
                const b = afterFit.cards[j];
                const ox = a.left < b.right && b.left < a.right;
                const oy = a.top < b.bottom && b.top < a.bottom;
                expect(ox && oy).toBe(false);
              }
            }

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
  );
});
