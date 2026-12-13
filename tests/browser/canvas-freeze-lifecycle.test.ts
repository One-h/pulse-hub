import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const LRU_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="lru-root"></div>
    <script type="module">
      import React, { useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { CanvasCard } from '/src/features/widgets/renderers/CanvasCard.tsx';
      import { THEMES } from '/src/shared/theme/tokens.ts';
      import { BUILTIN_WIDGET_CATALOG } from '/src/features/widgets/catalog/builtinCatalog.ts';

      const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar');
      const focus = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.focus-clock');

      const CARDS = Array.from({ length: 6 }, (_, i) => ({
        id: 'lru-card-' + (i + 1),
        code: i % 2 === 0 ? radar.package.viewJs : focus.package.viewJs,
        state: i % 2 === 0
          ? { title: 'CPU #' + (i + 1), value: 30 + i * 5, history: [12, 24, 38, 30 + i * 5] }
          : { mode: 'focus', label: 'Session #' + (i + 1), remainingSec: 900, totalSec: 1500, progress: 0.4, cycle: 2 },
      }));

      function Harness() {
        const [hidden, setHidden] = useState(false);
        window.__setHarnessHidden = (next) => setHidden(Boolean(next));
        return React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
          CARDS.map((card) =>
            React.createElement(
              'div',
              { key: card.id, 'data-harness-id': card.id, style: { width: 320, height: 180 } },
              React.createElement(CanvasCard, {
                widgetId: card.id,
                code: card.code,
                width: 320,
                height: 180,
                state: card.state,
                tokens: THEMES.obsidian,
                windowHidden: hidden,
                lowPower: false,
                developerMode: true,
              }),
            ),
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('lru-root')).render(
        React.createElement(React.StrictMode, null, React.createElement(Harness)),
      );
    </script>
  </body>
</html>`;

describe('L2/L3: Real Browser CanvasWorker Freeze/Unfreeze & Snapshot E2E (Issue #47)', () => {
  browserIt(
    'renders Focus Timer & CPU Pulse Radar non-blank, preserves snapshot on hide, thaws cleanly on visible, and supports LRU click-to-thaw',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(async (page) => {
            // --- Part A: Full App.tsx visibilitychange hide -> freeze -> unhide flow ---
            await page.navigate(`${baseUrl}/`);

            const appBoot = await page.evalJson<{ defaultFpsPills: number; defaultKindTags: number }>(`(async () => {
              const waitFor = async (fn, ms = 6000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 50));
                }
                throw new Error('Timed out waiting in App UI');
              };
              const addBtn = await waitFor(() => document.querySelector('button.canvas-add-card-btn'));
              addBtn.click();
              const focusRowBtn = await waitFor(() => {
                const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
                const focusRow = rows.find(
                  (r) =>
                    r.textContent &&
                    (r.textContent.includes('专注番茄钟') ||
                      r.textContent.includes('Focus Timer')),
                );
                return focusRow ? focusRow.querySelector('button') : null;
              });
              focusRowBtn.click();
              await waitFor(() => document.querySelector('[data-widget-id="com.pulsehub.focus-clock"] canvas'));
              await waitFor(() => document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"] canvas'));
              const defaultFpsPills = document.querySelectorAll('.canvas-fps-pill').length;
              const defaultKindTags = document.querySelectorAll('.widget-kind-tag').length;
              const settingsBtn = await waitFor(() =>
                document.querySelector('[data-testid="hud-settings-trigger"]'),
              );
              settingsBtn.click();
              const debugTab = await waitFor(() =>
                document.querySelector('[data-testid="settings-tab-debug"]'),
              );
              debugTab.click();
              const devToggle = await waitFor(() =>
                document.querySelector('[data-testid="developer-mode-toggle"]'),
              );
              devToggle.click();
              const closeSettingsBtn = await waitFor(() =>
                document.querySelector('[data-testid="settings-close-btn"]'),
              );
              closeSettingsBtn.click();
              await waitFor(() => document.querySelector('.canvas-fps-pill'));
              return { defaultFpsPills, defaultKindTags };
            })()`);

            expect(appBoot).toEqual({ defaultFpsPills: 0, defaultKindTags: 0 });

            const inspectScript = `(ids) => {
              const inspectCard = (selector) => {
                const root = document.querySelector(selector);
                const wrap = root?.querySelector('.canvas-card-wrap');
                const pill = root?.querySelector('.canvas-fps-pill');
                const canvas = root?.querySelector('canvas');
                if (!wrap || !pill || !canvas) {
                  return { missing: true, html: root?.innerHTML ?? null, bodyLen: document.body.innerHTML.length, bodyText: document.body.innerText.slice(0, 200) };
                }
                const probe = document.createElement('canvas');
                probe.width = Math.max(1, Math.min(canvas.width || 320, 340));
                probe.height = Math.max(1, Math.min(canvas.height || 200, 220));
                const ctx = probe.getContext('2d');
                ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
                const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
                let nonTransparent = 0;
                let distinct = 0;
                const r0 = data[0], g0 = data[1], b0 = data[2];
                for (let i = 0; i < data.length; i += 4) {
                  if (data[i + 3] > 0) nonTransparent++;
                  if (Math.abs(data[i] - r0) > 6 || Math.abs(data[i + 1] - g0) > 6 || Math.abs(data[i + 2] - b0) > 6) {
                    distinct++;
                  }
                }
                return {
                  frozen: wrap.getAttribute('data-worker-frozen'),
                  pill: pill.textContent?.trim() ?? '',
                  nonTransparent,
                  distinct,
                };
              };
              return Object.fromEntries(ids.map((id) => [id, inspectCard('[data-widget-id="' + id + '"]')]));
            }`;

            const initialCards = await page.evalJson<
              Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
            >(`(async () => {
              const inspect = ${inspectScript};
              const deadline = Date.now() + 8000;
              while (Date.now() < deadline) {
                const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
                const radar = snap['com.pulsehub.pulse-radar'];
                const focus = snap['com.pulsehub.focus-clock'];
                if (
                  radar && focus &&
                  radar.frozen === 'false' && focus.frozen === 'false' &&
                  radar.pill === '0 FPS' && focus.pill === '0 FPS' &&
                  radar.distinct > 200 && focus.distinct > 200
                ) {
                  return snap;
                }
                await new Promise((r) => setTimeout(r, 80));
              }
              return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
            })()`);

            expect(initialCards['com.pulsehub.pulse-radar']?.frozen).toBe('false');
            expect(initialCards['com.pulsehub.pulse-radar']?.pill).toBe('0 FPS');
            expect(initialCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
            expect(initialCards['com.pulsehub.focus-clock']?.frozen).toBe('false');
            expect(initialCards['com.pulsehub.focus-clock']?.pill).toBe('0 FPS');
            expect(initialCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

            // Hide document -> must freeze BOTH cards AND preserve non-blank frozenBitmap snapshots!
            const frozenCards = await page.evalJson<
              Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
            >(`(async () => {
              let mockHidden = true;
              Object.defineProperty(document, 'hidden', { configurable: true, get: () => mockHidden });
              window.__setMockHidden = (v) => { mockHidden = v; };
              document.dispatchEvent(new Event('visibilitychange'));

              const inspect = ${inspectScript};
              const deadline = Date.now() + 6000;
              while (Date.now() < deadline) {
                const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
                const r = snap['com.pulsehub.pulse-radar'];
                const f = snap['com.pulsehub.focus-clock'];
                if (r && f && r.frozen === 'true' && f.frozen === 'true' && r.distinct > 200 && f.distinct > 200) {
                  return snap;
                }
                await new Promise((r) => setTimeout(r, 60));
              }
              return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
            })()`);

            expect(page.errors).toEqual([]);
            expect(frozenCards['com.pulsehub.pulse-radar']).toMatchObject({
              frozen: 'true',
              pill: 'FROZEN · 0 FPS',
            });
            expect(frozenCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
            expect(frozenCards['com.pulsehub.focus-clock']).toMatchObject({
              frozen: 'true',
              pill: 'FROZEN · 0 FPS',
            });
            expect(frozenCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

            // Restore visibility -> both cards must unfreeze, re-render non-blank pixels, and settle to 0 FPS
            const restoredCards = await page.evalJson<
              Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
            >(`(async () => {
              window.__setMockHidden(false);
              document.dispatchEvent(new Event('visibilitychange'));
              window.dispatchEvent(new Event('focus'));

              const inspect = ${inspectScript};
              const deadline = Date.now() + 8000;
              while (Date.now() < deadline) {
                const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
                const r = snap['com.pulsehub.pulse-radar'];
                const f = snap['com.pulsehub.focus-clock'];
                if (
                  r && f &&
                  r.frozen === 'false' && f.frozen === 'false' &&
                  r.pill === '0 FPS' && f.pill === '0 FPS' &&
                  r.distinct > 200 && f.distinct > 200
                ) {
                  return snap;
                }
                await new Promise((r) => setTimeout(r, 80));
              }
              return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
            })()`);

            expect(restoredCards['com.pulsehub.pulse-radar']?.frozen).toBe('false');
            expect(restoredCards['com.pulsehub.pulse-radar']?.pill).toBe('0 FPS');
            expect(restoredCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
            expect(restoredCards['com.pulsehub.focus-clock']?.frozen).toBe('false');
            expect(restoredCards['com.pulsehub.focus-clock']?.pill).toBe('0 FPS');
            expect(restoredCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

            // --- Part B: > 5 Concurrent Workers LRU Eviction + Stay Frozen + Click to Thaw ---
            await page.navigate(`${baseUrl}/__issue47_lru.html`);

            const lruInspectScript = `() => {
              return Array.from(document.querySelectorAll('[data-harness-id]')).map((host) => {
                const id = host.getAttribute('data-harness-id');
                const wrap = host.querySelector('.canvas-card-wrap');
                const pill = host.querySelector('.canvas-fps-pill');
                const canvas = host.querySelector('canvas');
                let distinct = 0;
                if (canvas) {
                  const probe = document.createElement('canvas');
                  probe.width = 160;
                  probe.height = 90;
                  const ctx = probe.getContext('2d');
                  ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
                  const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
                  const r0 = data[0], g0 = data[1], b0 = data[2];
                  for (let i = 0; i < data.length; i += 4) {
                    if (Math.abs(data[i] - r0) > 6 || Math.abs(data[i + 1] - g0) > 6 || Math.abs(data[i + 2] - b0) > 6) {
                      distinct++;
                    }
                  }
                }
                return {
                  id,
                  frozen: wrap?.getAttribute('data-worker-frozen'),
                  pill: pill?.textContent?.trim() ?? '',
                  distinct,
                };
              });
            }`;

            const afterLru = await page.evalJson<
              Array<{ id: string; frozen: string; pill: string; distinct: number }>
            >(`(async () => {
              const readAll = ${lruInspectScript};
              const deadline = Date.now() + 12000;
              while (Date.now() < deadline) {
                const rows = readAll();
                if (
                  rows.length === 6 &&
                  rows[0].frozen === 'true' &&
                  rows[0].distinct > 100 &&
                  rows.slice(1).every((r) => r.frozen === 'false' && r.distinct > 100)
                ) {
                  await new Promise((r) => setTimeout(r, 250));
                  return readAll();
                }
                await new Promise((r) => setTimeout(r, 60));
              }
              return readAll();
            })()`);

            expect(page.errors).toEqual([]);
            expect(afterLru).toHaveLength(6);
            expect(afterLru[0].frozen).toBe('true');
            expect(afterLru[0].pill).toBe('FROZEN · 0 FPS');
            expect(afterLru[0].distinct).toBeGreaterThan(100);
            for (const activeCard of afterLru.slice(1)) {
              expect(activeCard.frozen).toBe('false');
              expect(activeCard.distinct).toBeGreaterThan(100);
            }

            // Click frozen lru-card-1 -> must thaw immediately, render non-blank, and LRU-evict lru-card-2
            const afterClickThaw = await page.evalJson<
              Array<{ id: string; frozen: string; pill: string; distinct: number }>
            >(`(async () => {
              const target = document.querySelector('[data-harness-id="lru-card-1"] .canvas-card-wrap');
              target.click();
              const readAll = ${lruInspectScript};
              const deadline = Date.now() + 6000;
              while (Date.now() < deadline) {
                const rows = readAll();
                if (
                  rows[0].frozen === 'false' &&
                  rows[0].distinct > 100 &&
                  rows[1].frozen === 'true' &&
                  rows[1].distinct > 100
                ) {
                  return rows;
                }
                await new Promise((r) => setTimeout(r, 60));
              }
              return readAll();
            })()`);

            expect(afterClickThaw[0].frozen).toBe('false');
            expect(afterClickThaw[0].distinct).toBeGreaterThan(100);
            expect(afterClickThaw[1].frozen).toBe('true');
            expect(afterClickThaw[1].pill).toBe('FROZEN · 0 FPS');
            expect(afterClickThaw[1].distinct).toBeGreaterThan(100);

            expect(page.errors).toEqual([]);
          });
        },
        {
          plugins: [
            {
              name: 'issue-47-lru-harness',
              configureServer(server) {
                server.middlewares.use('/__issue47_lru.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__issue47_lru.html',
                    LRU_HARNESS_HTML,
                  );
                  res.setHeader('Content-Type', 'text/html; charset=utf-8');
                  res.end(html);
                });
              },
            },
          ],
        },
      );
    },
    45000,
  );
});
