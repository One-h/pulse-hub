import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

async function captureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  if (process.env.CAPTURE_EVIDENCE !== '1') return;
  const dir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(dir, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', { format: 'png' })) as {
    data?: string;
  };
  if (result?.data) {
    fs.writeFileSync(path.join(dir, filename), Buffer.from(result.data, 'base64'));
  }
}

describe('L2/L3: Real Browser Scheduled Triggers CRUD, Quick Agent Bind & Test Fire E2E', () => {
  browserIt(
    'creates, edits, toggles, quick-binds to ACP card, test-fires, persists across reload, captures dark/light views, and deletes triggers with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });

            // 1. Create an active ACP session card on the canvas for quick binding
            const sessionId = await page.evalJson<string>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const cwdInput = document.querySelector('[data-testid="acp-cwd-input"]');
                  const submit = document.querySelector('.add-card-acp-section button[type="submit"]');
                  if (!cwdInput || !submit) {
                    reject(new Error('missing ACP add form'));
                    return;
                  }
                  setVal(cwdInput, '/tmp/projects/daily-ops');
                  submit.click();
                  setTimeout(() => {
                    const card = document.querySelector('.acp-session-card');
                    const sid = card?.getAttribute('data-session-id') ?? '';
                    if (!sid) {
                      reject(new Error('missing created ACP card'));
                      return;
                    }
                    resolve(sid);
                  }, 150);
                }, 100);
              });
            })()`);
            expect(sessionId).toBeTruthy();

            // 2. Open Settings -> Notifications -> Schedules subtab
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-schedules"]')?.click();
                    setTimeout(() => resolve(true), 150);
                  }, 150);
                }, 150);
              });
            })()`);

            // 3. Open the New Schedule editor, enable quick-bind to the ACP card
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="schedules-new-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const setTextarea = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              const nameEl = document.querySelector('[data-testid="schedule-name-input"]');
              const kindEl = document.querySelector('[data-testid="schedule-kind-select"]');
              const timeEl = document.querySelector('[data-testid="schedule-time-input"]');
              const missedEl = document.querySelector('[data-testid="schedule-missed-policy-select"]');
              const bindCheck = document.querySelector('[data-testid="schedule-quick-bind-checkbox"]');
              if (!nameEl || !kindEl || !timeEl || !missedEl || !bindCheck) {
                throw new Error('missing schedule editor fields');
              }
              setInput(nameEl, '晨间巡检任务');
              setSelect(kindEl, 'daily_time');
              setInput(timeEl, '09:30');
              setSelect(missedEl, 'fire_once_on_wake');
              if (!bindCheck.checked) bindCheck.click();

              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const sessEl = document.querySelector('[data-testid="schedule-quick-bind-session-select"]');
                  const promptEl = document.querySelector('[data-testid="schedule-quick-bind-prompt-input"]');
                  if (!sessEl || !promptEl) {
                    reject(new Error('missing quick-bind controls'));
                    return;
                  }
                  setSelect(sessEl, ${JSON.stringify(sessionId)});
                  setTextarea(promptEl, '晨间巡检：汇总 {{name}} ({{payload.task}})');
                  resolve(true);
                }, 100);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="schedule-editor-form"]')?.scrollIntoView({ block: 'center' });
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            await captureScreenshot(page, 'issue-456-schedules-editor-dark.png');

            // Save schedule + linked notification rule
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="schedule-save-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 280));

            const createdCardText = await page.evalJson<string>(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              return target?.textContent ?? '';
            })()`);
            expect(createdCardText).toContain('晨间巡检任务');
            expect(createdCardText).toMatch(/09:30/);
            expect(createdCardText).toMatch(/唤醒补发 1 次|Catch up once/);
            expect(createdCardText).toMatch(/自动执行|Auto-run/);

            // 4. Click "立即试跑" and verify lastFiredAt updates and ACP route executes
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              target?.querySelector('[data-testid="schedule-test-fire-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 350));

            const afterFireLast = await page.evalJson<string>(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              return target?.querySelector('[data-testid="schedule-last-fire"]')?.textContent ?? '';
            })()`);
            expect(afterFireLast).not.toMatch(/尚未触发|Never/);

            await captureScreenshot(page, 'issue-456-schedules-list-dark.png');

            // 5. Switch to edit -> change to 5-field cron (0 17 * * 5) -> save -> toggle off/on
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              target?.querySelector('[data-testid="schedule-edit-btn"]')?.click();
              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const kindEl = document.querySelector('[data-testid="schedule-kind-select"]');
                  if (!kindEl) { reject(new Error('missing kind select')); return; }
                  const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                  selectSetter.call(kindEl, 'cron');
                  kindEl.dispatchEvent(new Event('change', { bubbles: true }));
                  setTimeout(() => {
                    const cronEl = document.querySelector('[data-testid="schedule-cron-input"]');
                    if (!cronEl) { reject(new Error('missing cron input')); return; }
                    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                    inputSetter.call(cronEl, '0 17 * * 5');
                    cronEl.dispatchEvent(new Event('input', { bubbles: true }));
                    cronEl.dispatchEvent(new Event('change', { bubbles: true }));
                    document.querySelector('[data-testid="schedule-save-btn"]')?.click();
                    resolve(true);
                  }, 100);
                }, 100);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            // Toggle disabled and back enabled
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              target?.querySelector('[data-testid="schedule-enable-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            const disabledNext = await page.evalJson<string>(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              return target?.querySelector('[data-testid="schedule-next-fire"]')?.textContent ?? '';
            })()`);
            expect(disabledNext).toMatch(/已暂停|Paused/);

            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              target?.querySelector('[data-testid="schedule-enable-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            // 6. Verify routing history captured delivered event & target ACP card received prompt
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-open-center-btn"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="notif-center-tab-routing"]')?.click();
                  setTimeout(() => resolve(true), 120);
                }, 150);
              });
            })()`);
            const routingText = await page.evalJson<string>(
              `document.querySelector('[data-testid="notif-routing-history-box"]')?.textContent ?? ''`,
            );
            expect(routingText).toContain('晨间巡检任务');
            expect(routingText).toMatch(/已投递|Delivered/);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-center-close-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));
            const acpCardText = await page.evalJson<string>(
              `document.querySelector('[data-session-id="${sessionId}"]')?.textContent ?? ''`,
            );
            expect(acpCardText).toContain('晨间巡检');

            // 7. Reload page to verify persistence + capture light theme screenshot
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-schedules"]')?.click();
                    setTimeout(() => resolve(true), 150);
                  }, 150);
                }, 150);
              });
            })()`);

            const persistedText = await page.evalJson<string>(
              `document.querySelector('[data-testid="schedules-list"]')?.textContent ?? ''`,
            );
            expect(persistedText).toContain('晨间巡检任务');
            expect(persistedText).toContain('0 17 * * 5');

            // Switch theme to light for light-mode screenshot verification
            const switchedLight = await page.evalJson<boolean>(`(() => {
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const lightBtn = Array.from(document.querySelectorAll('.theme-option')).find((el) =>
                    /晨纸|纸白|浅色|Paper|Light/i.test(el.textContent ?? ''),
                  );
                  const found = Boolean(lightBtn);
                  lightBtn?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="notif-subtab-schedules"]')?.click();
                      setTimeout(() => resolve(found), 200);
                    }, 150);
                  }, 150);
                }, 150);
              });
            })()`);
            expect(switchedLight).toBe(true);
            await captureScreenshot(page, 'issue-456-schedules-light.png');

            // 8. Delete the created trigger and confirm removal
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('[data-testid="schedule-card"]'));
              const target = cards.find((c) => c.textContent?.includes('晨间巡检任务'));
              target?.querySelector('[data-testid="schedule-delete-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));
            const afterDeleteText = await page.evalJson<string>(
              `document.querySelector('[data-testid="schedules-section"]')?.textContent ?? ''`,
            );
            expect(afterDeleteText).not.toContain('晨间巡检任务');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
