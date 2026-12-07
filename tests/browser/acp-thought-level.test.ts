import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: ACP Thought Level Switching across Card, Focus Modal & Drawer (Issue #155)', () => {
  browserIt(
    'switches and persists thought level in card, focus view, and drawer while hiding controls for AGY with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Create a Codex card (supports thought levels) and an AGY card (no thought levels)
            const created = await page.evalJson<{
              codexId: string;
              agyId: string;
              codexHasSelect: boolean;
              codexInitialValue: string;
              agyHasAnyThoughtControl: boolean;
              permRectOk: boolean;
            }>(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const chips1 = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                  chips1.find((el) => el.textContent.includes('Codex')).click();
                  const cwd1 = document.querySelector('[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]');
                  setInput(cwd1, '/tmp/projects/codex-core');
                  document.querySelector('.add-card-acp-section button[type="submit"]').click();

                  setTimeout(() => {
                    document.querySelector('.canvas-add-card-btn').click();
                    setTimeout(() => {
                      const chips2 = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
                      chips2.find((el) => el.textContent.includes('AGY')).click();
                      const cwd2 = document.querySelector('[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]');
                      setInput(cwd2, '/tmp/projects/agy-service');
                      document.querySelector('.add-card-acp-section button[type="submit"]').click();

                      setTimeout(() => {
                        const codexCard = document.querySelector('.acp-session-card[data-acp-engine="codex"]');
                        const agyCard = document.querySelector('.acp-session-card[data-acp-engine="agy"]');
                        const codexSelect = codexCard?.querySelector('[data-testid="acp-thought-level-select"]');
                        const permGroup = codexCard?.querySelector('.acp-perm-mode-segmented');
                        const permBtns = Array.from(permGroup?.querySelectorAll('button') ?? []);
                        const permRectOk = Boolean(
                          permGroup &&
                            permGroup.getBoundingClientRect().width >= 100 &&
                            permBtns.length === 3 &&
                            permBtns.every((b) => b.getBoundingClientRect().width > 20),
                        );
                        resolve({
                          codexId: codexCard?.getAttribute('data-session-id') ?? '',
                          agyId: agyCard?.getAttribute('data-session-id') ?? '',
                          codexHasSelect: Boolean(codexSelect),
                          codexInitialValue: codexSelect?.value ?? '',
                          agyHasAnyThoughtControl: Boolean(
                            agyCard?.querySelector('[data-testid="acp-thought-level-select"], [data-testid="acp-thought-level-readonly"]'),
                          ),
                          permRectOk,
                        });
                      }, 150);
                    }, 100);
                  }, 150);
                }, 100);
              });
            })()`);

            expect(created.codexId).not.toBe('');
            expect(created.agyId).not.toBe('');
            expect(created.codexHasSelect).toBe(true);
            expect(created.codexInitialValue).toBe('medium');
            expect(created.agyHasAnyThoughtControl).toBe(false);
            expect(created.permRectOk).toBe(true);

            // 2. Switch thought level in card to 'xhigh', reload, and verify persistence
            const switchedInCard = await page.evalJson<{ value: string }>(`(() => {
              const select = document.querySelector('[data-session-id="' + ${JSON.stringify(created.codexId)} + '"] [data-testid="acp-thought-level-select"]');
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
              setter.call(select, 'xhigh');
              select.dispatchEvent(new Event('change', { bubbles: true }));
              return { value: select.value };
            })()`);
            expect(switchedInCard.value).toBe('xhigh');

            await page.reload({ waitAfterLoadMs: 700 });

            const persistedInCard = await page.evalJson<{ value: string; agyStillClean: boolean }>(`(() => {
              const select = document.querySelector('[data-session-id="' + ${JSON.stringify(created.codexId)} + '"] [data-testid="acp-thought-level-select"]');
              const agyCard = document.querySelector('[data-session-id="' + ${JSON.stringify(created.agyId)} + '"]');
              return {
                value: select?.value ?? '',
                agyStillClean: !agyCard?.querySelector('[data-testid="acp-thought-level-select"], [data-testid="acp-thought-level-readonly"]'),
              };
            })()`);
            expect(persistedInCard.value).toBe('xhigh');
            expect(persistedInCard.agyStillClean).toBe(true);

            // 3. Open Focus Modal, verify synced value, change to 'low', close, and verify card synced
            const focusResult = await page.evalJson<{
              initialInFocus: string;
              afterFocusChangeInCard: string;
            }>(`(() => {
              const focusBtn = document.querySelector('[data-session-id="' + ${JSON.stringify(created.codexId)} + '"] .acp-focus-btn');
              focusBtn.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const modal = document.querySelector('.acp-focus-modal');
                  const focusSelect = modal?.querySelector('[data-testid="acp-thought-level-select"]');
                  const initialInFocus = focusSelect?.value ?? '';
                  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                  setter.call(focusSelect, 'low');
                  focusSelect.dispatchEvent(new Event('change', { bubbles: true }));
                  setTimeout(() => {
                    modal?.querySelector('.ghost-btn')?.click();
                    setTimeout(() => {
                      const cardSelect = document.querySelector('[data-session-id="' + ${JSON.stringify(created.codexId)} + '"] [data-testid="acp-thought-level-select"]');
                      resolve({
                        initialInFocus,
                        afterFocusChangeInCard: cardSelect?.value ?? '',
                      });
                    }, 100);
                  }, 80);
                }, 120);
              });
            })()`);
            expect(focusResult.initialInFocus).toBe('xhigh');
            expect(focusResult.afterFocusChangeInCard).toBe('low');

            // 4. Open Right Drawer, switch thought level to 'high', reload, verify persisted, then switch engine to AGY -> hides control
            const drawerBeforeReload = await page.evalJson<{
              hasSelect: boolean;
              initial: string;
              afterChange: string;
            }>(`(() => {
              const btn = document.querySelector('[data-testid="hud-agent-trigger"]');
              if (btn) btn.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const drawer = document.querySelector('.acp-drawer');
                  const select = drawer?.querySelector('[data-testid="acp-thought-level-select"]');
                  const initial = select?.value ?? '';
                  if (select) {
                    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                    setter.call(select, 'high');
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                  setTimeout(() => {
                    resolve({
                      hasSelect: Boolean(select),
                      initial,
                      afterChange: drawer?.querySelector('[data-testid="acp-thought-level-select"]')?.value ?? '',
                    });
                  }, 100);
                }, 150);
              });
            })()`);
            expect(drawerBeforeReload.hasSelect).toBe(true);
            expect(drawerBeforeReload.initial).toBe('medium');
            expect(drawerBeforeReload.afterChange).toBe('high');

            await page.reload({ waitAfterLoadMs: 700 });

            const drawerAfterReload = await page.evalJson<{
              reloadedValue: string;
              agyHidesSelect: boolean;
            }>(`(() => {
              const btn = document.querySelector('[data-testid="hud-agent-trigger"]');
              if (btn) btn.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const drawer = document.querySelector('.acp-drawer');
                  const select = drawer?.querySelector('[data-testid="acp-thought-level-select"]');
                  const reloadedValue = select?.value ?? '';
                  const engineSelect = drawer?.querySelector('.agent-select');
                  if (engineSelect) {
                    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                    setter.call(engineSelect, 'agy');
                    engineSelect.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                  setTimeout(() => {
                    const afterAgy = drawer?.querySelector('[data-testid="acp-thought-level-select"], [data-testid="acp-thought-level-readonly"]');
                    resolve({
                      reloadedValue,
                      agyHidesSelect: !afterAgy,
                    });
                  }, 120);
                }, 150);
              });
            })()`);
            expect(drawerAfterReload.reloadedValue).toBe('high');
            expect(drawerAfterReload.agyHidesSelect).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
