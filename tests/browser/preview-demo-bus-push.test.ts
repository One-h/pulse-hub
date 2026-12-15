import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const EVIDENCE_DIR = resolve(process.cwd(), 'test-results');

async function captureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

describe('L2/L3: Browser Preview Demo Bus Push via previewTransport (Issue #427)', () => {
  browserIt(
    'emits preview demo bus events from previewTransport, updates pulse widgets & beam, shows preview toast, and logs 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 400 });
          await page.evalJson(`(() => {
            localStorage.clear();
            localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
              activeCanvasId: 'default',
              locale: 'zh-CN',
              theme: 'obsidian'
            }));
            localStorage.setItem('pulse-hub:preview:notifications-seeded', '1');
            localStorage.setItem('pulse-hub:preview:notification-rules', '[]');
            localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify({
              default: [
                { canvasId: 'default', widgetId: 'com.pulsehub.pulse-radar', x: 640, y: 260, w: 340, h: 200, visible: true, zIndex: 1 },
                { canvasId: 'default', widgetId: 'com.pulsehub.service-metrics', x: 80, y: 260, w: 300, h: 180, visible: true, zIndex: 2 }
              ]
            }));
          })()`);
          await page.reload({ ignoreCache: true, waitAfterLoadMs: 900 });

          // Open Settings -> Debug tab and capture screenshot
          await page.evalJson(`(async () => {
            const waitFor = async (fn, ms = 8000) => {
              const end = Date.now() + ms;
              while (Date.now() < end) {
                const v = fn();
                if (v) return v;
                await new Promise((r) => setTimeout(r, 40));
              }
              throw new Error('Timed out waiting for Debug tab');
            };
            const settingsBtn = await waitFor(() => document.querySelector('[data-testid="hud-settings-trigger"]'));
            settingsBtn.click();
            const debugTab = await waitFor(() => document.querySelector('[data-testid="settings-tab-debug"]'));
            debugTab.click();
            await waitFor(() => document.querySelector('[data-testid="debug-simulate-push-btn"]'));
            return true;
          })()`);
          await sleep(150);
          await captureScreenshot(page, 'issue-427-debug-tab.png');

          // Trigger preview demo bus push -> verify preview toast + live pulse beam + card update + 0 FPS settle
          const pushObservation = await page.evalJson<{
            toastText: string;
            midFlightPixels: number;
            settledPixels: number;
            radarHasContent: boolean;
            metricsHasContent: boolean;
          }>(`(async () => {
            const pushBtn = document.querySelector('[data-testid="debug-simulate-push-btn"]');
            if (!pushBtn) throw new Error('debug-simulate-push-btn not found');
            pushBtn.click();
            await new Promise((r) => setTimeout(r, 60));
            const toastText = document.querySelector('.toast-banner, [role="status"]')?.textContent ?? '';
            document.querySelector('[data-testid="settings-close-btn"]')?.click();

            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas?.getContext('2d');
            const countCanvasPixels = () => {
              if (!ctx || !pulseCanvas || pulseCanvas.width === 0 || pulseCanvas.height === 0) return 0;
              const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let count = 0;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 0) count++;
              }
              return count;
            };

            let midFlightPixels = 0;
            const deadline = Date.now() + 900;
            while (Date.now() < deadline) {
              const count = countCanvasPixels();
              if (count > midFlightPixels) midFlightPixels = count;
              if (midFlightPixels > 20) break;
              await new Promise((r) => setTimeout(r, 25));
            }

            let settledPixels = -1;
            const settleDeadline = Date.now() + 2000;
            while (Date.now() < settleDeadline) {
              settledPixels = countCanvasPixels();
              if (settledPixels === 0) break;
              await new Promise((r) => setTimeout(r, 60));
            }

            const radarEl = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]');
            const metricsEl = document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]');
            return {
              toastText,
              midFlightPixels,
              settledPixels,
              radarHasContent: Boolean(radarEl && (radarEl.textContent?.trim().length ?? 0) > 0),
              metricsHasContent: Boolean(metricsEl && (metricsEl.textContent?.trim().length ?? 0) > 0),
            };
          })()`);

          expect(pushObservation.toastText).toMatch(/预览模式|preview mode/i);
          expect(pushObservation.midFlightPixels).toBeGreaterThan(20);
          expect(pushObservation.settledPixels).toBe(0);
          expect(pushObservation.radarHasContent).toBe(true);
          expect(pushObservation.metricsHasContent).toBe(true);

          // Trigger one more push right before screenshot to capture visible canvas + toast/pulse state
          await page.evalJson(`(async () => {
            document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
            await new Promise((r) => setTimeout(r, 60));
            document.querySelector('[data-testid="settings-tab-debug"]')?.click();
            await new Promise((r) => setTimeout(r, 40));
            document.querySelector('[data-testid="debug-simulate-push-btn"]')?.click();
            document.querySelector('[data-testid="settings-close-btn"]')?.click();
            return true;
          })()`);
          await sleep(160);
          await captureScreenshot(page, 'issue-427-preview-pulse.png');

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
