import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

interface PulseBeamObservation {
  maxCurveAlpha: number;
  maxChordAlpha: number;
  maxEntryEdgeAlpha: number;
  maxLeftEdgeAlpha: number;
  maxRightEdgeAlpha: number;
  maxOppositeEdgeAlpha: number;
  sawArrivalAttr: boolean;
  sawArrivalClass: boolean;
  sawNonEmptyCanvas: boolean;
  afterSettlePixels: number;
  arrivalAfterSettle: string | null;
  rafCountDuringPulse: number;
  rafDeltaWhileIdle: number;
  chordSeparationPx: number;
}

/**
 * Verify clear alpha signal separation along the Bezier curve vs. the linear chord.
 * Tolerates faint (< 5%) bloom/trail feathering while still catching straight-line regressions.
 */
function expectCurvedSignalSeparation(run: PulseBeamObservation): void {
  expect(run.maxCurveAlpha).toBeGreaterThanOrEqual(20);
  expect(run.maxChordAlpha).toBeLessThanOrEqual(12);
  expect(run.maxCurveAlpha).toBeGreaterThan(run.maxChordAlpha * 3);
}

/**
 * Verify perimeter spread reaches the contact edge, both vertical sides, and opposite edge on canvas.
 */
function expectPerimeterSpreadVisible(run: PulseBeamObservation): void {
  expect(run.maxEntryEdgeAlpha).toBeGreaterThanOrEqual(20);
  expect(run.maxLeftEdgeAlpha).toBeGreaterThanOrEqual(12);
  expect(run.maxRightEdgeAlpha).toBeGreaterThanOrEqual(12);
  expect(run.maxOppositeEdgeAlpha).toBeGreaterThanOrEqual(12);
}

describe('L2/L3: Real Browser Fiber-Optic Pulse, Perimeter Spread, Reduced Motion & 0 FPS Idle', () => {
  browserIt(
    'renders curved fiber-optic pulse + point-outward rounded-rect perimeter spread in real browser, honors reduced-motion, and drops cleanly to 0 FPS',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          // Instrument main-thread window.requestAnimationFrame before page scripts execute
          await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
              window.__pulseTestRafCount = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                window.__pulseTestRafCount += 1;
                return origRaf(cb);
              };
            })();`,
          });

          // Place pulse-radar lower-right on the canvas (opposite the left-aligned .hud-brand-mark) so its
          // HUD-to-card Bezier curve bows widely off the straight chord across all locales/HUD widths and zoom-out levels,
          // and disable random preview alert badges so simulatePush() cannot shift .hud-brand-mark mid-pulse.
          await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 400 });
          await page.evalJson(`(() => {
            localStorage.setItem('pulse-hub:preview:notifications-seeded', '1');
            localStorage.setItem('pulse-hub:preview:notification-rules', '[]');
            localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify({
              default: [
                { canvasId: 'default', widgetId: 'com.pulsehub.pulse-radar', x: 760, y: 380, w: 340, h: 200, visible: true, zIndex: 1 },
                { canvasId: 'default', widgetId: 'com.pulsehub.service-metrics', x: 60, y: 360, w: 300, h: 180, visible: true, zIndex: 2 }
              ]
            }));
          })()`);
          await page.reload({ ignoreCache: true, waitAfterLoadMs: 900 });

          const triggerAndObservePulse = () =>
            page.evalJson<PulseBeamObservation>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const openBtn = document.querySelector('[data-testid="hud-settings-trigger"]');
              if (!openBtn) throw new Error('Settings button not found');
              openBtn.click();
              await sleep(60);

              const debugTab = document.querySelector('[data-testid="settings-tab-debug"]');
              if (!debugTab) throw new Error('Debug tab not found');
              debugTab.click();
              await sleep(40);

              const pushBtn = document.querySelector('[data-testid="debug-simulate-push-btn"]');
              const closeBtn = document.querySelector('[data-testid="settings-close-btn"]');
              if (!pushBtn || !closeBtn) throw new Error('Push or close button not found');

              const cardEl = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]');
              const brandEl = document.querySelector('.hud-brand-mark');
              const dockEl = document.querySelector('.hud-dock');
              const cardRect = cardEl.getBoundingClientRect();
              const brandRect = brandEl.getBoundingClientRect();
              const dockRect = dockEl.getBoundingClientRect();
              const p0 = {
                x: brandRect.left + brandRect.width / 2,
                y: dockRect.bottom - 2,
              };
              const cx = cardRect.left + cardRect.width / 2;
              const cy = cardRect.top + cardRect.height / 2;
              const dx = p0.x - cx;
              const dyCenter = p0.y - cy;
              const hw = Math.max(1, cardRect.width / 2 - 1);
              const hh = Math.max(1, cardRect.height / 2 - 1);
              const edgeT = Math.min(
                Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity,
                Math.abs(dyCenter) > 1e-6 ? hh / Math.abs(dyCenter) : Infinity,
              );
              const p3 = { x: cx + dx * edgeT, y: cy + dyCenter * edgeT };
              const dy = p3.y - p0.y;
              const signY = dy >= 0 ? 1 : -1;
              const bendY = Math.max(44, Math.abs(dy) * 0.48);
              const p1 = { x: p0.x, y: p0.y + signY * bendY };
              const p2 = {
                x: p3.x,
                y: p3.y - signY * Math.min(bendY, Math.max(24, Math.abs(dy) * 0.45)),
              };
              const evalBezier = (t) => {
                const u = 1 - t;
                return {
                  x: u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
                  y: u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y,
                };
              };

              const canvas = document.querySelector('canvas.global-pulse-canvas');
              const canvasRect = canvas.getBoundingClientRect();
              const scaleX = canvasRect.width > 0 ? canvas.width / canvasRect.width : 1;
              const scaleY = canvasRect.height > 0 ? canvas.height / canvasRect.height : 1;
              const ctx = canvas.getContext('2d');
              const sampleMaxAlphaBox = (cssX, cssY, radius) => {
                const px = (cssX - canvasRect.left) * scaleX;
                const py = (cssY - canvasRect.top) * scaleY;
                const x0 = Math.max(0, Math.round(px - radius * scaleX));
                const y0 = Math.max(0, Math.round(py - radius * scaleY));
                const w = Math.max(1, Math.min(canvas.width - x0, Math.round((radius * 2 + 1) * scaleX)));
                const h = Math.max(1, Math.min(canvas.height - y0, Math.round((radius * 2 + 1) * scaleY)));
                if (w <= 0 || h <= 0) return 0;
                const data = ctx.getImageData(x0, y0, w, h).data;
                let maxA = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > maxA) maxA = data[i];
                }
                return maxA;
              };
              const canvasTotalNonZeroPixels = () => {
                if (canvas.width === 0 || canvas.height === 0) return 0;
                const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                let count = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > 0) count += 1;
                }
                return count;
              };

              window.__pulseTestRafCount = 0;
              pushBtn.click();
              closeBtn.click();

              const curvePt = evalBezier(0.25);
              const chordPt = {
                x: p0.x + (p3.x - p0.x) * 0.25,
                y: p0.y + (p3.y - p0.y) * 0.25,
              };
              const entryProbe = { x: p3.x, y: cardRect.top - 1.0 };
              const leftProbe = { x: cardRect.left - 1.0, y: cardRect.top + cardRect.height * 0.5 };
              const rightProbe = { x: cardRect.right + 1.0, y: cardRect.top + cardRect.height * 0.5 };
              const oppositeProbe = {
                x: cardRect.left + cardRect.right - p3.x,
                y: cardRect.bottom + 1.0,
              };

              let maxCurveAlpha = 0;
              let maxChordAlpha = 0;
              let maxEntryEdgeAlpha = 0;
              let maxLeftEdgeAlpha = 0;
              let maxRightEdgeAlpha = 0;
              let maxOppositeEdgeAlpha = 0;
              let sawArrivalAttr = false;
              let sawArrivalClass = false;
              let sawNonEmptyCanvas = false;

              const startAt = performance.now();
              while (performance.now() - startAt < 1150) {
                if (canvas.width > 0 && canvas.height > 0) {
                  const ca = sampleMaxAlphaBox(curvePt.x, curvePt.y, 6);
                  const la = sampleMaxAlphaBox(chordPt.x, chordPt.y, 4);
                  const ea = sampleMaxAlphaBox(entryProbe.x, entryProbe.y, 8);
                  const lSideA = sampleMaxAlphaBox(leftProbe.x, leftProbe.y, 8);
                  const rSideA = sampleMaxAlphaBox(rightProbe.x, rightProbe.y, 8);
                  const oppA = sampleMaxAlphaBox(oppositeProbe.x, oppositeProbe.y, 10);

                  if (ca > maxCurveAlpha) maxCurveAlpha = ca;
                  if (la > maxChordAlpha) maxChordAlpha = la;
                  if (ea > maxEntryEdgeAlpha) maxEntryEdgeAlpha = ea;
                  if (lSideA > maxLeftEdgeAlpha) maxLeftEdgeAlpha = lSideA;
                  if (rSideA > maxRightEdgeAlpha) maxRightEdgeAlpha = rSideA;
                  if (oppA > maxOppositeEdgeAlpha) maxOppositeEdgeAlpha = oppA;
                  if (!sawNonEmptyCanvas && (ca > 0 || ea > 0)) {
                    sawNonEmptyCanvas = true;
                  }
                }
                if (cardEl.getAttribute('data-pulse-arrival') === 'true') {
                  sawArrivalAttr = true;
                }
                if (cardEl.classList.contains('widget-frame-pulse-arrival')) {
                  sawArrivalClass = true;
                }
                await sleep(16);
              }

              const afterSettlePixels = canvasTotalNonZeroPixels();
              const arrivalAfterSettle = cardEl.getAttribute('data-pulse-arrival');
              const rafCountDuringPulse = window.__pulseTestRafCount;

              await sleep(350);
              const rafDeltaWhileIdle = window.__pulseTestRafCount - rafCountDuringPulse;

              return {
                maxCurveAlpha,
                maxChordAlpha,
                maxEntryEdgeAlpha,
                maxLeftEdgeAlpha,
                maxRightEdgeAlpha,
                maxOppositeEdgeAlpha,
                sawArrivalAttr,
                sawArrivalClass,
                sawNonEmptyCanvas,
                afterSettlePixels,
                arrivalAfterSettle,
                rafCountDuringPulse,
                rafDeltaWhileIdle,
                chordSeparationPx: Math.hypot(curvePt.x - chordPt.x, curvePt.y - chordPt.y),
              };
            })()`);

          // 1. Normal motion: verify curved Bezier signal separation, perimeter spread around all sides,
          // no CSS whole-border flash on .widget-frame, and strict 0 FPS idle after settle
          const normalRun = await triggerAndObservePulse();
          expect(normalRun.chordSeparationPx).toBeGreaterThan(20);
          expect(normalRun.sawNonEmptyCanvas).toBe(true);
          expectCurvedSignalSeparation(normalRun);
          expectPerimeterSpreadVisible(normalRun);
          expect(normalRun.sawArrivalAttr).toBe(false);
          expect(normalRun.sawArrivalClass).toBe(false);
          expect(normalRun.afterSettlePixels).toBe(0);
          expect(normalRun.arrivalAfterSettle).toBeNull();
          expect(normalRun.rafCountDuringPulse).toBeGreaterThan(10);
          expect(normalRun.rafDeltaWhileIdle).toBe(0);

          // 2. Canvas pan + zoom alignment: zoom out (changes scale & offset), trigger pulse, verify perimeter alignment
          await page.evalJson(`(() => {
            const zoomOut = document.querySelector(
              '[data-testid="canvas-zoom-out-btn"], button[aria-label="缩小画布"], button[aria-label="Zoom out canvas"]',
            );
            if (!zoomOut) throw new Error('Zoom out button not found');
            zoomOut.click();
            zoomOut.click();
          })()`);
          await sleep(120);
          const zoomedRun = await triggerAndObservePulse();
          expect(zoomedRun.chordSeparationPx).toBeGreaterThan(20);
          expectCurvedSignalSeparation(zoomedRun);
          expectPerimeterSpreadVisible(zoomedRun);
          expect(zoomedRun.afterSettlePixels).toBe(0);
          expect(zoomedRun.rafDeltaWhileIdle).toBe(0);

          // Reset zoom before remaining checks
          await page.evalJson(`(() => {
            const resetBtn = document.querySelector('.zoom-readout-btn');
            resetBtn?.click();
          })()`);
          await sleep(100);

          // 3. Reduced motion: skip traveling & perimeter canvas animation (0 rAF frames) + static border highlight
          await page.cdp.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
          });
          const reducedRun = await triggerAndObservePulse();
          expect(reducedRun.rafCountDuringPulse).toBe(0);
          expect(reducedRun.rafDeltaWhileIdle).toBe(0);
          expect(reducedRun.maxCurveAlpha).toBeLessThanOrEqual(8);
          expect(reducedRun.sawArrivalAttr).toBe(true);
          expect(reducedRun.sawArrivalClass).toBe(true);
          expect(reducedRun.arrivalAfterSettle).toBeNull();

          // 4. Window hidden: immediately cancels in-flight rAF pulse and clears canvas to 0 FPS
          await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });
          await sleep(60);
          const hiddenResult = await page.evalJson<{ nonZero: number; rafDeltaWhileHidden: number }>(
            `(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              await sleep(50);
              document.querySelector('[data-testid="settings-tab-debug"]')?.click();
              await sleep(30);
              const pushBtn = document.querySelector('[data-testid="debug-simulate-push-btn"]');
              const closeBtn = document.querySelector('[data-testid="settings-close-btn"]');
              pushBtn?.click();
              closeBtn?.click();
              await sleep(90);

              let hiddenState = true;
              Object.defineProperty(document, 'hidden', {
                configurable: true,
                get: () => hiddenState,
              });
              document.dispatchEvent(new Event('visibilitychange'));
              await sleep(60);

              const canvas = document.querySelector('canvas.global-pulse-canvas');
              const ctx = canvas.getContext('2d');
              const data =
                canvas.width > 0 && canvas.height > 0
                  ? ctx.getImageData(0, 0, canvas.width, canvas.height).data
                  : [];
              let nonZero = 0;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 0) nonZero += 1;
              }
              const rafAtHide = window.__pulseTestRafCount;
              await sleep(260);
              const rafDeltaWhileHidden = window.__pulseTestRafCount - rafAtHide;

              hiddenState = false;
              document.dispatchEvent(new Event('visibilitychange'));
              await sleep(40);
              return { nonZero, rafDeltaWhileHidden };
            })()`,
          );
          expect(hiddenResult.nonZero).toBe(0);
          expect(hiddenResult.rafDeltaWhileHidden).toBe(0);

          // 5. Switch across all 4 themes under normal motion without errors
          await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });
          for (const themeId of ['paper', 'slate', 'amber', 'obsidian'] as const) {
            await page.evalJson(
              `localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(themeId)})`,
            );
            await page.reload({ ignoreCache: true, waitAfterLoadMs: 450 });
            const themeRun = await triggerAndObservePulse();
            expectCurvedSignalSeparation(themeRun);
            expectPerimeterSpreadVisible(themeRun);
            expect(themeRun.afterSettlePixels).toBe(0);
            expect(themeRun.rafDeltaWhileIdle).toBe(0);
          }

          await sleep(10);
          expect(page.errors).toEqual([]);
        });
      });
    },
    60000,
  );
});
