import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: Auto-Deliver Canvas Artifacts Toggle across Settings, New Form, Card, Focus & Drawer (Issue #212)', () => {
  browserIt(
    'persists global default, inherits/overrides on creation, and syncs per-session toggles across Card, Focus Modal & Drawer with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open Settings -> AI 助手 tab, verify default OFF, toggle ON, and verify persistence across reload
            const settingsToggle = await page.evalJson<{
              initialChecked: boolean;
              initialPill: string;
              afterChecked: boolean;
              afterPill: string;
            }>(`(() => {
              document.querySelector('[data-testid="hud-settings-btn"], button[title*="设置"], button[title*="Settings"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const agentTabBtn = document.querySelector('[data-testid="settings-tab-agent"]');
                  agentTabBtn?.click();
                  setTimeout(() => {
                    const toggle = document.querySelector('[data-testid="auto-deliver-artifacts-toggle"]');
                    const pill = document.querySelector('[data-testid="auto-deliver-artifacts-pill"]');
                    const initialChecked = Boolean(toggle?.checked);
                    const initialPill = pill?.textContent?.trim() ?? '';
                    toggle?.click();
                    setTimeout(() => {
                      resolve({
                        initialChecked,
                        initialPill,
                        afterChecked: Boolean(toggle?.checked),
                        afterPill: document.querySelector('[data-testid="auto-deliver-artifacts-pill"]')?.textContent?.trim() ?? '',
                      });
                    }, 100);
                  }, 120);
                }, 120);
              });
            })()`);

            expect(settingsToggle.initialChecked).toBe(false);
            expect(settingsToggle.afterChecked).toBe(true);
            expect(settingsToggle.afterPill).not.toBe(settingsToggle.initialPill);

            await page.reload({ waitAfterLoadMs: 700 });

            const persistedGlobal = await page.evalJson<{ checked: boolean }>(`(() => {
              document.querySelector('[data-testid="hud-settings-btn"], button[title*="设置"], button[title*="Settings"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-agent"]')?.click();
                  setTimeout(() => {
                    const toggle = document.querySelector('[data-testid="auto-deliver-artifacts-toggle"]');
                    const checked = Boolean(toggle?.checked);
                    document.querySelector('.settings-modal .icon-btn, [aria-label="关闭设置"], [aria-label="Close settings"]')?.click();
                    resolve({ checked });
                  }, 120);
                }, 120);
              });
            })()`);
            expect(persistedGlobal.checked).toBe(true);

            // 2. Create Session A (inherits global ON) and Session B (overridden OFF in form)
            const created = await page.evalJson<{
              formInheritedOn: boolean;
              sessionAId: string;
              sessionBId: string;
              sessionAActive: string;
              sessionBActive: string;
              layoutClean: boolean;
            }>(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const formToggle1 = document.querySelector('[data-testid="add-acp-auto-deliver-toggle"]');
                  const formInheritedOn = formToggle1?.getAttribute('data-active') === 'true';
                  const cwd1 = document.querySelector('[data-testid="acp-cwd-input"]');
                  setInput(cwd1, '/tmp/projects/alpha-service');
                  document.querySelector('.add-card-acp-section button[type="submit"]').click();

                  setTimeout(() => {
                    document.querySelector('.canvas-add-card-btn').click();
                    setTimeout(() => {
                      const formToggle2 = document.querySelector('[data-testid="add-acp-auto-deliver-toggle"]');
                      // Override OFF before creating Session B
                      formToggle2?.click();
                      const chips = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                      chips.find((el) => el.textContent.includes('Codex'))?.click();
                      const cwd2 = document.querySelector('[data-testid="acp-cwd-input"]');
                      setInput(cwd2, '/tmp/projects/beta-worker');
                      document.querySelector('.add-card-acp-section button[type="submit"]').click();

                      setTimeout(() => {
                        const cards = Array.from(document.querySelectorAll('.acp-session-card'));
                        const cardA = cards.find((c) => c.textContent?.includes('alpha-service'));
                        const cardB = cards.find((c) => c.textContent?.includes('beta-worker'));
                        const toggleA = cardA?.querySelector('[data-testid="acp-auto-deliver-toggle"]');
                        const toggleB = cardB?.querySelector('[data-testid="acp-auto-deliver-toggle"]');
                        const permGroup = cardB?.querySelector('.acp-perm-mode-segmented');
                        const permBtns = Array.from(permGroup?.querySelectorAll('button') ?? []);
                        const layoutClean = Boolean(
                          toggleA &&
                            toggleB &&
                            toggleA.getBoundingClientRect().width >= 50 &&
                            permGroup &&
                            permGroup.getBoundingClientRect().width >= 100 &&
                            permBtns.length === 3 &&
                            permBtns.every((b) => b.getBoundingClientRect().width > 20),
                        );
                        resolve({
                          formInheritedOn,
                          sessionAId: cardA?.getAttribute('data-session-id') ?? '',
                          sessionBId: cardB?.getAttribute('data-session-id') ?? '',
                          sessionAActive: toggleA?.getAttribute('data-active') ?? '',
                          sessionBActive: toggleB?.getAttribute('data-active') ?? '',
                          layoutClean,
                        });
                      }, 150);
                    }, 120);
                  }, 150);
                }, 120);
              });
            })()`);

            expect(created.formInheritedOn).toBe(true);
            expect(created.sessionAId).not.toBe('');
            expect(created.sessionBId).not.toBe('');
            expect(created.sessionAActive).toBe('true');
            expect(created.sessionBActive).toBe('false');
            expect(created.layoutClean).toBe(true);

            // 3. Toggle Session B ON directly on card, reload, and verify persistence while Session A stays ON
            const toggledCard = await page.evalJson<{ active: string }>(`(() => {
              const btn = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionBId)} + '"] [data-testid="acp-auto-deliver-toggle"]');
              btn?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({ active: btn?.getAttribute('data-active') ?? '' });
                }, 80);
              });
            })()`);
            expect(toggledCard.active).toBe('true');

            await page.reload({ waitAfterLoadMs: 700 });

            const persistedCards = await page.evalJson<{ a: string; b: string }>(`(() => {
              const btnA = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionAId)} + '"] [data-testid="acp-auto-deliver-toggle"]');
              const btnB = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionBId)} + '"] [data-testid="acp-auto-deliver-toggle"]');
              return {
                a: btnA?.getAttribute('data-active') ?? '',
                b: btnB?.getAttribute('data-active') ?? '',
              };
            })()`);
            expect(persistedCards.a).toBe('true');
            expect(persistedCards.b).toBe('true');

            // 4. Open Focus Modal for Session B, verify synced ON, toggle OFF, close, verify Card B synced OFF
            const focusSync = await page.evalJson<{
              initialInFocus: string;
              afterFocusToggleInCard: string;
              sessionAUnchanged: string;
            }>(`(() => {
              const focusBtn = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionBId)} + '"] .acp-focus-btn');
              focusBtn?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const modal = document.querySelector('.acp-focus-modal');
                  const focusToggle = modal?.querySelector('[data-testid="focus-acp-auto-deliver-toggle"]');
                  const initialInFocus = focusToggle?.getAttribute('data-active') ?? '';
                  focusToggle?.click();
                  setTimeout(() => {
                    modal?.querySelector('.ghost-btn')?.click();
                    setTimeout(() => {
                      const cardBToggle = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionBId)} + '"] [data-testid="acp-auto-deliver-toggle"]');
                      const cardAToggle = document.querySelector('[data-session-id="' + ${JSON.stringify(created.sessionAId)} + '"] [data-testid="acp-auto-deliver-toggle"]');
                      resolve({
                        initialInFocus,
                        afterFocusToggleInCard: cardBToggle?.getAttribute('data-active') ?? '',
                        sessionAUnchanged: cardAToggle?.getAttribute('data-active') ?? '',
                      });
                    }, 100);
                  }, 80);
                }, 120);
              });
            })()`);

            expect(focusSync.initialInFocus).toBe('true');
            expect(focusSync.afterFocusToggleInCard).toBe('false');
            expect(focusSync.sessionAUnchanged).toBe('true');

            // 5. Open Right Drawer (inherits global ON), toggle OFF, reload, and verify independent override persists
            const drawerBeforeReload = await page.evalJson<{
              initial: string;
              afterToggle: string;
            }>(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const toggle = document.querySelector('[data-testid="drawer-acp-auto-deliver-toggle"]');
                  const initial = toggle?.getAttribute('data-active') ?? '';
                  toggle?.click();
                  setTimeout(() => {
                    resolve({
                      initial,
                      afterToggle: toggle?.getAttribute('data-active') ?? '',
                    });
                  }, 100);
                }, 150);
              });
            })()`);
            expect(drawerBeforeReload.initial).toBe('true');
            expect(drawerBeforeReload.afterToggle).toBe('false');

            await page.reload({ waitAfterLoadMs: 700 });

            const drawerAfterReload = await page.evalJson<{ reloaded: string }>(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const toggle = document.querySelector('[data-testid="drawer-acp-auto-deliver-toggle"]');
                  resolve({ reloaded: toggle?.getAttribute('data-active') ?? '' });
                }, 150);
              });
            })()`);
            expect(drawerAfterReload.reloaded).toBe('false');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
