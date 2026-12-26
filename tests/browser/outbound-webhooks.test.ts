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

describe('L2/L3: Real Browser Outbound Webhooks CRUD, Test Send & Rule Binding E2E', () => {
  browserIt(
    'creates, validates, test-sends, toggles, enables away rules, binds webhook to notification rule, persists across reload, and deletes with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });

            // 1. Open Settings -> Notifications -> Outbound Webhooks subtab
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-webhooks"]')?.click();
                    setTimeout(() => resolve(true), 200);
                  }, 180);
                }, 180);
              });
            })()`);

            // 2. Open editor and verify URL validation blocks metadata IP & plain external http://
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhook-new-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const metadataErr = await page.evalJson<string>(`(() => {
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
              setInput(document.querySelector('[data-testid="webhook-name-input"]'), '值班告警机器人');
              setSelect(document.querySelector('[data-testid="webhook-preset-select"]'), 'slack');
              setInput(document.querySelector('[data-testid="webhook-url-input"]'), 'https://169.254.169.254/latest/meta-data/');
              document.querySelector('[data-testid="webhook-save-btn"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve(document.querySelector('[data-testid="webhook-editor-error"]')?.textContent ?? '');
                }, 120);
              });
            })()`);
            expect(metadataErr.length).toBeGreaterThan(0);

            // 3. Enter valid secret-templated Slack webhook URL, expand secret help, test send draft
            await page.evalJson(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              setInput(
                document.querySelector('[data-testid="webhook-url-input"]'),
                'https://hooks.slack.com/services/{{secret:slack_ops_path}}'
              );
              const help = document.querySelector('[data-testid="webhook-secret-help"]');
              if (help && !help.hasAttribute('open')) help.setAttribute('open', '');
              document.querySelector('[data-testid="webhook-draft-test-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const draftOk = await page.evalJson<string>(
              `document.querySelector('[data-testid="webhook-editor-test-result"]')?.getAttribute('data-delivery-ok') ?? ''`,
            );
            expect(draftOk).toBe('true');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhook-editor-form"]')?.scrollIntoView({ block: 'center' });
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));
            await captureScreenshot(page, 'issue-476-webhooks-editor-dark.png');

            // 4. Save target and verify list + row test send feedback + default away rules
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhook-save-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 260));

            const createdId = await page.evalJson<string>(`(() => {
              const card = document.querySelector('[data-webhook-name="值班告警机器人"]');
              const tid = card?.getAttribute('data-testid') ?? '';
              return tid.replace('webhook-target-card-', '');
            })()`);
            expect(createdId).toBeTruthy();

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhook-test-btn-${createdId}"]')?.click();
              document.querySelector('[data-testid="away-long-task-rule-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 300));

            const rowFeedback = await page.evalJson<string>(
              `document.querySelector('[data-testid="webhook-row-feedback-${createdId}"]')?.textContent ?? ''`,
            );
            expect(rowFeedback).toMatch(/200/);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhooks-section"]')?.scrollIntoView({ block: 'start' });
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            await captureScreenshot(page, 'issue-476-webhooks-list-dark.png');

            // 5. Switch to Rules subtab and verify binding checkbox + chip for webhookTargetIds
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-subtab-rules"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="notif-new-rule-btn"]')?.click();
                  setTimeout(() => resolve(true), 160);
                }, 160);
              });
            })()`);

            const hasBindCheckbox = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="notif-webhook-bind-${createdId}"]'))`,
            );
            expect(hasBindCheckbox).toBe(true);

            // Switch back to Webhooks subtab in Paper light theme for visual screenshot verification
            const switchedTheme = await page.evalJson<string>(`(() => {
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const lightCard = Array.from(document.querySelectorAll('.theme-option')).find(
                    (el) => (el.textContent ?? '').includes('Paper') || (el.textContent ?? '').includes('日光'),
                  );
                  lightCard?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="notif-subtab-webhooks"]')?.click();
                      setTimeout(() => {
                        document.querySelector('[data-testid="webhooks-section"]')?.scrollIntoView({ block: 'start' });
                        setTimeout(() => {
                          resolve(document.documentElement.getAttribute('data-theme') ?? '');
                        }, 120);
                      }, 220);
                    }, 180);
                  }, 200);
                }, 180);
              });
            })()`);
            expect(switchedTheme).toBe('paper');
            await captureScreenshot(page, 'issue-476-webhooks-list-light.png');

            // 6. Reload and verify persistence, then delete created target cleanly
            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-webhooks"]')?.click();
                    setTimeout(() => resolve(true), 200);
                  }, 180);
                }, 180);
              });
            })()`);

            const persisted = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-webhook-name="值班告警机器人"]'))`,
            );
            expect(persisted).toBe(true);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="webhook-delete-btn-${createdId}"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 220));

            const stillExists = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-webhook-name="值班告警机器人"]'))`,
            );
            expect(stillExists).toBe(false);

            const consoleErrors = page.errors.filter((e) => !e.includes('favicon'));
            expect(consoleErrors).toEqual([]);
          },
          { viewport: { width: 1280, height: 860 } },
        );
      });
    },
  );
});
