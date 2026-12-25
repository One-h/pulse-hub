import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

// 1x1 teal PNG data URL for deterministic offline preview attachment testing
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_457_SCREENSHOTS === '1';
const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results');

async function maybeCaptureScreenshot(
  page: { cdp: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> } },
  filename: string,
): Promise<void> {
  if (!CAPTURE_SCREENSHOTS) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })) as { data: string };
  fs.writeFileSync(path.join(SCREENSHOT_DIR, filename), Buffer.from(shot.data, 'base64'));
}

describe('L2: Browser Quick Capture floating window & Settings hotkey config (Issue #457)', () => {
  browserIt(
    'renders Quick Capture clipboard previews, switches modes, dispatches task & saves note, and closes on Esc with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            // Seed deterministic clipboard snapshot + zh-CN locale + obsidian dark theme
            await page.navigate(baseUrl, { waitAfterLoadMs: 400 });
            await page.evalJson(`(() => {
              localStorage.setItem('pulse-hub:theme-id', 'obsidian');
              localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
                alwaysOnTop: false,
                framelessGlass: false,
                globalHotkeyEnabled: true,
                globalHotkey: 'CommandOrControl+Shift+P',
                quickCaptureHotkeyEnabled: true,
                quickCaptureHotkey: 'Alt+Shift+P',
                closeToTray: true,
                activeCanvasId: 'default',
                locale: 'zh-CN',
              }));
              localStorage.setItem('pulse-hub:preview:quick-capture-clipboard', JSON.stringify({
                text: 'TypeError: Cannot read properties of undefined (reading "layout")\\n  at renderCard (HybridCanvas.tsx:214)',
                image: {
                  attachment: {
                    id: 'clip-img-1',
                    kind: 'image',
                    name: 'clipboard.png',
                    mimeType: 'image/png',
                    path: 'quick-capture/clipboard.png',
                    sizeBytes: 1280,
                  },
                  previewDataUrl: ${JSON.stringify(SAMPLE_PNG_DATA_URL)},
                },
                capturedAt: Date.now(),
              }));
              return true;
            })()`);

            // Navigate to the standalone Quick Capture window
            await page.navigate(`${baseUrl}/?window=quick-capture`, { waitAfterLoadMs: 500 });

            const initialState = await page.evalJson<{
              hasPanel: boolean;
              mode: string | null;
              hasCanvasRoot: boolean;
              hasTextPreview: boolean;
              hasImagePreview: boolean;
              textIncluded: boolean;
              imageIncluded: boolean;
              submitDisabled: boolean;
            }>(`(() => {
              const panel = document.querySelector('[data-testid="quick-capture-panel"]');
              const textCheck = document.querySelector('[data-testid="qc-include-clipboard-text"]');
              const imgCheck = document.querySelector('[data-testid="qc-attachment-include"]');
              const submitBtn = document.querySelector('[data-testid="qc-submit-btn"]');
              return {
                hasPanel: Boolean(panel),
                mode: panel?.getAttribute('data-mode') ?? null,
                hasCanvasRoot: Boolean(document.querySelector('.hybrid-canvas-root')),
                hasTextPreview: Boolean(document.querySelector('[data-testid="qc-clipboard-text-preview"]')),
                hasImagePreview: Boolean(document.querySelector('[data-testid="qc-attachment-preview"]')),
                textIncluded: Boolean(textCheck?.checked),
                imageIncluded: Boolean(imgCheck?.checked),
                submitDisabled: Boolean(submitBtn?.disabled),
              };
            })()`);

            expect(initialState.hasPanel).toBe(true);
            expect(initialState.mode).toBe('dispatch_acp');
            // Standalone Quick Capture window must NOT mount the main canvas.
            expect(initialState.hasCanvasRoot).toBe(false);
            expect(initialState.hasTextPreview).toBe(true);
            expect(initialState.hasImagePreview).toBe(true);
            expect(initialState.textIncluded).toBe(true);
            expect(initialState.imageIncluded).toBe(true);
            expect(initialState.submitDisabled).toBe(false);

            // Capture screenshot: dispatch mode (dark)
            await page.evalJson(`(() => {
              const input = document.querySelector('[data-testid="qc-text-input"]');
              if (input) {
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                setter.call(input, '定位并修复卡片布局空指针报错，补齐单测');
                input.dispatchEvent(new Event('input', { bubbles: true }));
              }
              return true;
            })()`);
            await maybeCaptureScreenshot(page, 'issue-457-quick-capture-dispatch-dark.png');

            // Switch to canvas_note mode via tab click
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="qc-tab-note"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="quick-capture-panel"]')?.getAttribute('data-mode') === 'canvas_note'`,
              3000,
            );
            await maybeCaptureScreenshot(page, 'issue-457-quick-capture-note-dark.png');

            // Toggle light theme (paper) and capture both modes after CSS transitions settle
            await page.evalJson(`(async () => {
              localStorage.setItem('pulse-hub:theme-id', 'paper');
              window.dispatchEvent(new StorageEvent('storage', { key: 'pulse-hub:theme-id', newValue: 'paper' }));
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            await page.waitFor(`document.documentElement.dataset.theme === 'paper'`, 3000);
            await maybeCaptureScreenshot(page, 'issue-457-quick-capture-note-light.png');

            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="qc-tab-dispatch"]')?.click();
              await new Promise((r) => setTimeout(r, 220));
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="quick-capture-panel"]')?.getAttribute('data-mode') === 'dispatch_acp'`,
              3000,
            );
            await maybeCaptureScreenshot(page, 'issue-457-quick-capture-dispatch-light.png');

            // Restore dark theme and verify include checkboxes toggle cleanly
            const toggleResult = await page.evalJson<{
              afterUncheckText: boolean;
              afterUncheckImg: boolean;
              disabledWhenEmpty: boolean;
              afterRecheckText: boolean;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const input = document.querySelector('[data-testid="qc-text-input"]');
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              setter.call(input, '');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              const textCheck = document.querySelector('[data-testid="qc-include-clipboard-text"]');
              const imgCheck = document.querySelector('[data-testid="qc-attachment-include"]');
              textCheck.click();
              imgCheck.click();
              await delay(50);
              const disabledWhenEmpty = Boolean(document.querySelector('[data-testid="qc-submit-btn"]')?.disabled);
              const afterUncheckText = textCheck.checked;
              const afterUncheckImg = imgCheck.checked;
              textCheck.click();
              await delay(50);
              return {
                afterUncheckText,
                afterUncheckImg,
                disabledWhenEmpty,
                afterRecheckText: textCheck.checked,
              };
            })()`);

            expect(toggleResult.afterUncheckText).toBe(false);
            expect(toggleResult.afterUncheckImg).toBe(false);
            expect(toggleResult.disabledWhenEmpty).toBe(true);
            expect(toggleResult.afterRecheckText).toBe(true);

            // Submit a canvas note and verify confirmation banner + persisted artifact card
            await page.evalJson(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="qc-tab-note"]')?.click();
              await delay(50);
              const titleInput = document.querySelector('[data-testid="qc-note-title-input"]');
              const tSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              tSetter.call(titleInput, '线上报错速记');
              titleInput.dispatchEvent(new Event('input', { bubbles: true }));
              const textInput = document.querySelector('[data-testid="qc-text-input"]');
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              setter.call(textInput, '复现路径：切换画布后触发空指针');
              textInput.dispatchEvent(new Event('input', { bubbles: true }));
              await delay(40);
              document.querySelector('[data-testid="qc-submit-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="qc-success-banner"]'))`,
              4000,
            );
            const notePersisted = await page.evalJson<{
              bannerText: string;
              hasCustomCard: boolean;
            }>(`(() => {
              const customRaw = localStorage.getItem('pulse-hub:preview:custom-widgets') || '{}';
              return {
                bannerText: document.querySelector('[data-testid="qc-success-banner"]')?.textContent || '',
                hasCustomCard: customRaw.includes('线上报错速记'),
              };
            })()`);
            expect(notePersisted.bannerText).toContain('已保存');
            expect(notePersisted.hasCustomCard).toBe(true);

            // Dispatch an ACP task and verify session + task zone + remembered prefs
            await page.evalJson(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="qc-tab-dispatch"]')?.click();
              await delay(50);
              const engineSel = document.querySelector('[data-testid="qc-engine-select"]');
              engineSel.value = 'claude';
              engineSel.dispatchEvent(new Event('change', { bubbles: true }));
              const cwdInput = document.querySelector('[data-testid="qc-cwd-input"]');
              const iSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              iSetter.call(cwdInput, '/tmp/demo-project');
              cwdInput.dispatchEvent(new Event('input', { bubbles: true }));
              const textInput = document.querySelector('[data-testid="qc-text-input"]');
              const tSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              tSetter.call(textInput, '帮我排查 layout 空指针');
              textInput.dispatchEvent(new Event('input', { bubbles: true }));
              await delay(40);
              document.querySelector('[data-testid="qc-submit-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `document.querySelector('[data-testid="qc-success-banner"]')?.textContent?.includes('已派发')`,
              4000,
            );
            const dispatchPersisted = await page.evalJson<{
              rememberedEngine: string | null;
              rememberedCwd: string | null;
              hasTaskZone: boolean;
            }>(`(() => {
              const settings = JSON.parse(localStorage.getItem('pulse-hub:desktop-settings-preview') || '{}');
              const zonesRaw = localStorage.getItem('pulse-hub:preview:zones-by-canvas') || '{}';
              return {
                rememberedEngine: settings.quickCaptureEngine ?? null,
                rememberedCwd: settings.quickCaptureCwd ?? null,
                hasTaskZone: zonesRaw.includes('zone-task-'),
              };
            })()`);
            expect(dispatchPersisted.rememberedEngine).toBe('claude');
            expect(dispatchPersisted.rememberedCwd).toBe('/tmp/demo-project');
            expect(dispatchPersisted.hasTaskZone).toBe(true);

            // Press Escape to dismiss cleanly (no uncaught errors).
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="quick-capture-panel"]')?.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
              );
              return true;
            })()`);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 680, height: 300, deviceScaleFactor: 2 } },
        );
      });
    },
    30_000,
  );

  browserIt(
    'configures, records, disables, and validates Quick Capture hotkey in Settings DesktopTab with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 650 });
            await page.evalJson(`(async () => {
              localStorage.setItem('pulse-hub:theme-id', 'obsidian');
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              await delay(140);
              document.querySelector('[data-testid="settings-tab-desktop"]')?.click();
              await delay(140);
              const sec = document.querySelector('[data-testid="quick-capture-hotkey-section"]');
              sec?.scrollIntoView({ block: 'center' });
              await delay(80);
              return true;
            })()`);

            await maybeCaptureScreenshot(page, 'issue-457-settings-quick-capture-hotkey.png');

            const recordResult = await page.evalJson<{
              capturedValue: string;
              hintVisible: boolean;
              statusDisabledText: string;
              presetApplied: string;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const input = document.querySelector('[data-testid="quick-capture-hotkey-input"]');
              const recordBtn = document.querySelector('[data-testid="quick-capture-hotkey-record-btn"]');
              recordBtn.click();
              await delay(60);
              const hintVisible = Boolean(document.querySelector('[data-testid="quick-capture-recording-hint"]'));
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'O',
                code: 'KeyO',
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await delay(60);
              const capturedValue = input.value;

              // Disable via toggle switch
              const toggle = document.querySelector('[data-testid="quick-capture-hotkey-toggle"]');
              toggle.click();
              await delay(120);
              const statusDisabledText = document.querySelector('[data-testid="quick-capture-hotkey-status"]')?.textContent || '';

              // Re-enable via preset chip
              document.querySelector('[data-testid="quick-capture-preset-alt-shift-space"]')?.click();
              await delay(120);
              return {
                capturedValue,
                hintVisible,
                statusDisabledText,
                presetApplied: input.value,
              };
            })()`);

            expect(recordResult.hintVisible).toBe(true);
            expect(recordResult.capturedValue).toBe('Alt+Shift+O');
            expect(recordResult.statusDisabledText).toMatch(/已停用|Disabled/i);
            expect(recordResult.presetApplied).toBe('Alt+Shift+Space');

            // Apply a hotkey colliding with global hotkey -> conflict error renders
            const conflictShown = await page.evalJson<boolean>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const input = document.querySelector('[data-testid="quick-capture-hotkey-input"]');
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(input, 'CommandOrControl+Shift+P');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              await delay(40);
              document.querySelector('[data-testid="quick-capture-hotkey-apply-btn"]')?.click();
              await delay(160);
              return Boolean(document.querySelector('[data-testid="quick-capture-hotkey-error"]'));
            })()`);
            expect(conflictShown).toBe(true);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 2 } },
        );
      });
    },
    30_000,
  );
});
