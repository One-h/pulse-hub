import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';
import { buildSampleHitlSnapshot } from '../helpers/hitlSampleSnapshot';

describe('L3: Browser E2E Interactive Flow (confirm / choice / form + ui_present)', () => {
  browserIt(
    'auto-reveals on urgency=attention and completes choice, form, and present dismissal with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            const snap = buildSampleHitlSnapshot();

            // Inject live HITL snapshot via browser preview bridge -> urgency: 'attention' must auto-open tray
            const injectRes = await page.evalJson<{ trayOpen: boolean; badge: string }>(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-hitl', { detail: ${JSON.stringify(snap)} }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    trayOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
                    badge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                  });
                }, 120);
              });
            })()`);

            expect(injectRes).toEqual({ trayOpen: true, badge: '2' });

            // 1. Submit choice card with optional comment
            const choiceRes = await page.evalJson<{ remainingBadge: string; toast: string }>(`(() => {
              const card = document.querySelector('[data-testid="hitl-ask-ask-choice-1"]');
              const commentInput = card.querySelector('.hitl-comment-input');
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(commentInput, 'Looks good');
              commentInput.dispatchEvent(new Event('input', { bubbles: true }));
              card.querySelector('[data-hitl-choice="approve"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    remainingBadge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                    toast: document.querySelector('.hud-toast')?.textContent ?? '',
                  });
                }, 120);
              });
            })()`);
            expect(choiceRes.remainingBadge).toBe('1');
            expect(choiceRes.toast).toContain('approve');

            // 2. Submit form card -> all pending asks resolved, so top-bar numeric badge disappears immediately
            // even while the 1 ephemeral ui_present card remains in the inbox tray
            const formRes = await page.evalJson<{
              hasBadge: boolean;
              hasPresentCard: boolean;
              toast: string;
            }>(`(() => {
              const formCard = document.querySelector('[data-testid="hitl-ask-ask-form-2"]');
              formCard.querySelector('button[type="submit"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    hasBadge: Boolean(document.querySelector('[data-testid="hud-hitl-count"]')),
                    hasPresentCard: Boolean(document.querySelector('[data-testid="hitl-present-opencode-build-1"]')),
                    toast: document.querySelector('.hud-toast')?.textContent ?? '',
                  });
                }, 120);
              });
            })()`);
            expect(formRes.hasBadge).toBe(false);
            expect(formRes.hasPresentCard).toBe(true);
            expect(formRes.toast).toMatch(/Form|表单/i);

            // 3. Dismiss ephemeral ui_present card
            const presentRes = await page.evalJson<{ hasBadge: boolean; emptyVisible: boolean }>(`(() => {
              const presentCard = document.querySelector('[data-testid="hitl-present-opencode-build-1"]');
              presentCard.querySelector('.hitl-dismiss-btn').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    hasBadge: Boolean(document.querySelector('[data-testid="hud-hitl-count"]')),
                    emptyVisible: Boolean(document.querySelector('.hitl-empty-state')),
                  });
                }, 120);
              });
            })()`);
            expect(presentRes).toEqual({ hasBadge: false, emptyVisible: true });
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
