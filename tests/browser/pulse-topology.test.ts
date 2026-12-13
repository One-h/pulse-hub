import { describe, expect } from 'vitest';
import { PULSE_TOPOLOGY_PREF_KEY } from '../../src/features/canvas/effects/pulseTopology';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Real Browser Event Bus Pulse Topology Layer & Toggle Verification', () => {
  browserIt(
    'renders live Bezier pulses behind cards on global-pulse-canvas, returns to 0 non-transparent pixels when idle, and honors toggle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(`${baseUrl}/`);

          const idleSnap = await page.evalJson<{
            pulseZ: number;
            stageZ: number;
            togglePressed: string | null;
            nonZeroPixels: number;
          }>(`(async () => {
            const waitFor = async (fn, ms = 8000) => {
              const end = Date.now() + ms;
              while (Date.now() < end) {
                const v = fn();
                if (v) return v;
                await new Promise((r) => setTimeout(r, 40));
              }
              throw new Error('Timed out waiting for HybridCanvas');
            };
            const pulseCanvas = await waitFor(() => document.querySelector('canvas.global-pulse-canvas'));
            const stage = await waitFor(() => document.querySelector('.hybrid-canvas-stage'));
            const toggle = await waitFor(() => document.querySelector('[data-pulse-topology-toggle="true"]'));
            await new Promise((r) => setTimeout(r, 250));
            const ctx = pulseCanvas.getContext('2d');
            const img = ctx && pulseCanvas.width > 0 ? ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data : [];
            let nonZeroPixels = 0;
            for (let i = 3; i < img.length; i += 4) {
              if (img[i] > 0) nonZeroPixels++;
            }
            return {
              pulseZ: Number(getComputedStyle(pulseCanvas).zIndex),
              stageZ: Number(getComputedStyle(stage).zIndex),
              togglePressed: toggle.getAttribute('aria-pressed'),
              nonZeroPixels,
            };
          })()`);

          expect(idleSnap.stageZ).toBeGreaterThan(idleSnap.pulseZ);
          expect(idleSnap.togglePressed).toBe('true');
          expect(idleSnap.nonZeroPixels).toBe(0);

          // Trigger real live push via Settings -> Debug, close Settings immediately, and inspect mid-flight canvas pixels
          const midFlightPixels = await page.evalJson<number>(`(async () => {
            const settingsBtn = document.querySelector('[data-testid="hud-settings-trigger"]');
            settingsBtn.click();
            await new Promise((r) => setTimeout(r, 60));
            const debugTab = document.querySelector('[data-testid="settings-tab-debug"]');
            debugTab.click();
            await new Promise((r) => setTimeout(r, 40));
            const pushBtn = document.querySelector('[data-testid="debug-simulate-push-btn"]');
            pushBtn.click();
            document.querySelector('[data-testid="settings-close-btn"]')?.click();
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const deadline = Date.now() + 600;
            let bestCount = 0;
            while (Date.now() < deadline) {
              const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let count = 0;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 0) count++;
              }
              if (count > bestCount) bestCount = count;
              if (bestCount > 20) return bestCount;
              await new Promise((r) => setTimeout(r, 30));
            }
            return bestCount;
          })()`);
          expect(midFlightPixels).toBeGreaterThan(20);

          // Wait until pulse settles -> canvas clears back to 0 non-transparent pixels (0 FPS idle)
          const settledPixels = await page.evalJson<number>(`(async () => {
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const deadline = Date.now() + 2000;
            let lastCount = -1;
            while (Date.now() < deadline) {
              const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let count = 0;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 0) count++;
              }
              lastCount = count;
              if (count === 0) return 0;
              await new Promise((r) => setTimeout(r, 60));
            }
            return lastCount;
          })()`);
          expect(settledPixels).toBe(0);

          // Toggle pulse topology OFF via BottomDock and verify persistence + zero drawn pixels on push
          const disabledSnap = await page.evalJson<{
            stored: string | null;
            pressed: string | null;
            pixels: number;
          }>(`(async () => {
            const toggle = document.querySelector('[data-pulse-topology-toggle="true"]');
            toggle.click();
            await new Promise((r) => setTimeout(r, 40));
            document.querySelector('[data-testid="hud-settings-trigger"]').click();
            await new Promise((r) => setTimeout(r, 40));
            document.querySelector('[data-testid="settings-tab-debug"]').click();
            await new Promise((r) => setTimeout(r, 40));
            document.querySelector('[data-testid="debug-simulate-push-btn"]').click();
            document.querySelector('[data-testid="settings-close-btn"]')?.click();
            await new Promise((r) => setTimeout(r, 180));
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
            let pixels = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) pixels++;
            }
            return {
              stored: localStorage.getItem(${JSON.stringify(PULSE_TOPOLOGY_PREF_KEY)}),
              pressed: toggle.getAttribute('aria-pressed'),
              pixels,
            };
          })()`);

          expect(disabledSnap.stored).toBe('false');
          expect(disabledSnap.pressed).toBe('false');
          expect(disabledSnap.pixels).toBe(0);
          expect(page.errors).toEqual([]);
        });
      });
    },
    45000,
  );
});
