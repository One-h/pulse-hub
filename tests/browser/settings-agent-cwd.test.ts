import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Browser Settings -> Agent Default CWD Picker & Clear Flow (Issue #123)', () => {
  browserIt(
    'renders Choose Folder alongside Clear in Settings -> Agent, degrades gracefully in browser preview, and persists clear',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const layoutCheck = await page.evalJson<{
            pickDisabled: boolean;
            hasPreviewHint: boolean;
            clearHiddenInitially: boolean;
            clearAppearsOnInput: boolean;
            sameRow: boolean;
            clearedValue: string;
            clearHiddenAfterClear: boolean;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
            await delay(120);
            document.querySelector('[data-testid="settings-tab-agent"]')?.click();
            await delay(120);

            const input = document.querySelector('[data-testid="agent-default-cwd-input"]');
            const pickBtn = document.querySelector('[data-testid="agent-default-cwd-pick-btn"]');
            const previewHint = document.querySelector('[data-testid="agent-default-cwd-preview-hint"]');
            if (!input || !pickBtn) throw new Error('missing default cwd controls');

            const clearHiddenInitially = !document.querySelector('[data-testid="agent-default-cwd-clear-btn"]');

            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, '/Users/demo/project-alpha');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await delay(120);

            const clearBtn = document.querySelector('[data-testid="agent-default-cwd-clear-btn"]');
            const clearAppearsOnInput = Boolean(clearBtn);
            const pickRect = pickBtn.getBoundingClientRect();
            const clearRect = clearBtn ? clearBtn.getBoundingClientRect() : null;
            const inputRect = input.getBoundingClientRect();
            const sameRow = Boolean(
              clearRect &&
                Math.abs(inputRect.top - pickRect.top) < 8 &&
                Math.abs(pickRect.top - clearRect.top) < 8 &&
                pickRect.right < clearRect.left + 2,
            );

            clearBtn?.click();
            await delay(120);

            return {
              pickDisabled: pickBtn.disabled,
              hasPreviewHint: Boolean(previewHint && previewHint.textContent?.trim()),
              clearHiddenInitially,
              clearAppearsOnInput,
              sameRow,
              clearedValue: input.value,
              clearHiddenAfterClear: !document.querySelector('[data-testid="agent-default-cwd-clear-btn"]'),
            };
          })()`);

          expect(layoutCheck).toEqual({
            pickDisabled: true,
            hasPreviewHint: true,
            clearHiddenInitially: true,
            clearAppearsOnInput: true,
            sameRow: true,
            clearedValue: '',
            clearHiddenAfterClear: true,
          });
        });
      });
    },
  );
});
