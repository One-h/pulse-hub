import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2/L3: Real Browser Notification Rule CRUD, Test-Fire, Card Highlight & Shortcut E2E', () => {
  browserIt(
    'supports rule creation, test-fire highlighting, mute toggle, history read/clear, and widget shortcut without console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 900 });

            // 1. Open widget config modal for CPU Pulse Radar and jump to alert configuration
            await page.evalJson(`(() => {
              const cfgBtn = document.querySelector('[data-widget-config-btn="com.pulsehub.pulse-radar"]');
              if (!cfgBtn) throw new Error('missing radar config button');
              cfgBtn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            await page.evalJson(`(() => {
              const jump = document.querySelector('[data-testid="widget-config-notif-btn"]');
              if (!jump) throw new Error('missing widget config notifications shortcut');
              jump.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const filteredBanner = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="notif-topic-filter-banner"]')?.textContent ?? null`,
            );
            expect(filteredBanner).toMatch(/CPU Pulse Radar|CPU 脉冲雷达/);

            // 2. Create a new rule via the editor UI
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-new-rule-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const nameInput = document.querySelector('[data-testid="notif-rule-name-input"]');
              const titleInput = document.querySelector('[data-testid="notif-os-title-input"]');
              if (!nameInput || !titleInput) throw new Error('missing rule editor inputs');
              setVal(nameInput, 'E2E CPU Alert');
              setVal(titleInput, 'E2E Alert {{cpuPercent}}%');
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 100));

            await page.evalJson(`(() => {
              const saveBtn = document.querySelector('[data-testid="notif-save-rule-btn"]');
              saveBtn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const ruleListText = await page.evalJson<string>(
              `document.querySelector('[data-testid="notifications-settings-tab"]')?.textContent ?? ''`,
            );
            expect(ruleListText).toContain('E2E CPU Alert');

            // 3. Test-fire the newly created rule & verify history + card highlight
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('.notif-rule-card'));
              const card = cards.find((c) => c.textContent?.includes('E2E CPU Alert'));
              if (!card) throw new Error('missing E2E CPU Alert card');
              const btn = card.querySelector('[data-testid="notif-rule-test-btn"]');
              btn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const afterTestFire = await page.evalJson<{
              historyText: string;
              highlighted: string | null;
            }>(`(() => ({
              historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
              highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
            }))()`);
            expect(afterTestFire.historyText).toContain('E2E Alert');
            expect(afterTestFire.highlighted).toBe('true');

            // 4. Toggle global mute on & clear history
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-global-mute-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const mutedState = await page.evalJson<boolean>(
              `Boolean(JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}').notificationsMuted)`,
            );
            expect(mutedState).toBe(true);

            await page.evalJson(`(() => {
              const clearBtn = document.querySelector('[data-testid="notif-clear-history-btn"]');
              clearBtn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const afterClear = await page.evalJson<{
              historyText: string;
              highlighted: string | null;
            }>(`(() => ({
              historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
              highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
            }))()`);
            expect(afterClear.historyText).toMatch(/暂无通知触发记录|No notification triggers recorded yet/);
            expect(afterClear.highlighted).toBe('false');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
