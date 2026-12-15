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

describe('L2/L3: Issue #442 Unified Test Bus Push Smoke (4 Cards + Pulse Beam + Toast)', () => {
  browserIt(
    'updates all 4 demo cards, animates and settles pulse beam, shows toast, and logs 0 console errors',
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
          })()`);
          await page.reload({ ignoreCache: true, waitAfterLoadMs: 900 });

          // Install focus-clock and webhook-alerts via BottomDock Add Card popover so all 4 demo cards are mounted
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
            return true;
          })()`);
          await sleep(180);

          for (const slug of ['focus-clock', 'webhook-alerts']) {
            await page.waitFor(
              `(() => {
                const row = document.querySelector('.add-card-popover [data-catalog-slug="' + ${JSON.stringify(slug)} + '"]');
                const btn = row?.querySelector('button');
                return Boolean(btn && !btn.disabled);
              })()`,
              10_000,
              50,
            );
            await page.evalJson(`(() => {
              const row = document.querySelector('.add-card-popover [data-catalog-slug="' + ${JSON.stringify(slug)} + '"]');
              row?.querySelector('button')?.click();
              return true;
            })()`);
            await sleep(120);
          }

          // Close popover
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
            return true;
          })()`);
          await sleep(250);

          // Verify all 4 demo widgets are present on canvas
          for (const widgetId of [
            'com.pulsehub.pulse-radar',
            'com.pulsehub.service-metrics',
            'com.pulsehub.focus-clock',
            'com.pulsehub.webhook-alerts',
          ]) {
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="' + ${JSON.stringify(widgetId)} + '"]'))`,
              10_000,
              50,
            );
          }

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
          await captureScreenshot(page, 'issue-442-debug-tab.png');

          const snapshotBefore = await page.evalJson<Record<string, string>>(`(() => ({
            radar: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.textContent ?? '',
            metrics: document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]')?.textContent ?? '',
            focus: document.querySelector('[data-widget-id="com.pulsehub.focus-clock"]')?.textContent ?? '',
            alerts: document.querySelector('[data-widget-id="com.pulsehub.webhook-alerts"]')?.textContent ?? '',
          }))()`);

          const observation = await page.evalJson<{
            toastText: string;
            midFlightPixels: number;
            settledPixels: number;
            after: Record<string, string>;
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

            return {
              toastText,
              midFlightPixels,
              settledPixels,
              after: {
                radar: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.textContent ?? '',
                metrics: document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]')?.textContent ?? '',
                focus: document.querySelector('[data-widget-id="com.pulsehub.focus-clock"]')?.textContent ?? '',
                alerts: document.querySelector('[data-widget-id="com.pulsehub.webhook-alerts"]')?.textContent ?? '',
              },
            };
          })()`);

          expect(observation.toastText).toMatch(/已发送测试数据（预览模式）|Sent test data \(preview mode\)/i);
          expect(observation.midFlightPixels).toBeGreaterThan(20);
          expect(observation.settledPixels).toBe(0);
          expect(observation.after.radar.trim().length).toBeGreaterThan(0);
          expect(observation.after.metrics.trim().length).toBeGreaterThan(0);
          expect(observation.after.focus.trim().length).toBeGreaterThan(0);
          expect(observation.after.alerts.trim().length).toBeGreaterThan(0);
          expect(observation.after.alerts).not.toBe(snapshotBefore.alerts);

          // Trigger one more push to capture visible canvas + pulse beam + toast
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
          await captureScreenshot(page, 'issue-442-preview-pulse.png');

          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
