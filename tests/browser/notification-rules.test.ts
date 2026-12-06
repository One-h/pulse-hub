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

            // 1. Open widget config modal for CPU Pulse Radar and click "配置此卡提醒"
            await page.evalJson(`(() => {
              const cfgBtn = document.querySelector('[aria-label="配置 CPU Pulse Radar"]');
              if (!cfgBtn) throw new Error('missing radar config button');
              cfgBtn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            await page.evalJson(`(() => {
              const btns = Array.from(document.querySelectorAll('button'));
              const jump = btns.find((b) => b.textContent && b.textContent.includes('配置此卡提醒'));
              if (!jump) throw new Error('missing 配置此卡提醒 shortcut');
              jump.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const filteredBanner = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="notif-topic-filter-banner"]')?.textContent ?? null`,
            );
            expect(filteredBanner).toContain('CPU Pulse Radar');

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
              const nameInput = document.querySelector('[aria-label="规则名称"]');
              const titleInput = document.querySelector('[aria-label="通知标题模板"]');
              if (!nameInput || !titleInput) throw new Error('missing rule editor inputs');
              setVal(nameInput, 'E2E CPU Alert');
              setVal(titleInput, 'E2E 告警 {{cpuPercent}}%');
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 100));

            await page.evalJson(`(() => {
              const form = document.querySelector('[data-testid="notif-rule-editor"]');
              const saveBtn = Array.from(form.querySelectorAll('button')).find((b) => b.textContent?.includes('保存规则'));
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
              const btn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('测试触发'));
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
            expect(afterTestFire.historyText).toContain('E2E 告警');
            expect(afterTestFire.highlighted).toBe('true');

            // 4. Toggle global mute on & clear history
            await page.evalJson(`(() => {
              document.querySelector('[aria-label="全局静音"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const mutedState = await page.evalJson<boolean>(
              `Boolean(JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}').notificationsMuted)`,
            );
            expect(mutedState).toBe(true);

            await page.evalJson(`(() => {
              const box = document.querySelector('[data-testid="notif-history-box"]');
              const clearBtn = Array.from(box.querySelectorAll('button')).find((b) => b.textContent?.includes('清空历史'));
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
            expect(afterClear.historyText).toContain('暂无通知触发记录');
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
