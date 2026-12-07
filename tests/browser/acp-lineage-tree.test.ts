import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';

describe('L3: ACP Orthogonal Lineage Tree, Status Semantics, 0-FPS Freeze, Spawn Reveal & Spotlight Dimming', () => {
  browserIt(
    'renders orthogonal rounded bus trunk with semantic status colors, throttled running flow -> 0 FPS idle, spotlight dimming, live spawn reveal, and reduced-motion freeze with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 400 });

            const canvases = [{ id: 'default', name: 'Workspace', sortOrder: 0 }];
            const baseSessions = [
              {
                sessionId: 'tree-parent',
                canvasId: 'default',
                title: 'Orchestrator',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                x: 60,
                y: 80,
                w: 320,
                h: 220,
                visible: true,
                zIndex: 1,
                pinned: false,
                status: 'idle',
                createdAt: 1000,
                updatedAt: 1000,
              },
              {
                sessionId: 'tree-child-run',
                canvasId: 'default',
                title: 'Worker Run',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'tree-parent',
                x: 440,
                y: 80,
                w: 320,
                h: 160,
                visible: true,
                zIndex: 2,
                pinned: false,
                status: 'running',
                createdAt: 1001,
                updatedAt: 1001,
              },
              {
                sessionId: 'tree-child-wait',
                canvasId: 'default',
                title: 'Worker Wait',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'tree-parent',
                x: 440,
                y: 290,
                w: 320,
                h: 160,
                visible: true,
                zIndex: 3,
                pinned: false,
                status: 'waiting',
                createdAt: 1002,
                updatedAt: 1002,
              },
              {
                sessionId: 'tree-child-err',
                canvasId: 'default',
                title: 'Worker Error',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'tree-parent',
                x: 440,
                y: 500,
                w: 320,
                h: 160,
                visible: true,
                zIndex: 4,
                pinned: false,
                status: 'error',
                createdAt: 1003,
                updatedAt: 1003,
              },
              {
                sessionId: 'tree-child-done',
                canvasId: 'default',
                title: 'Worker Done',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'tree-parent',
                x: 80,
                y: 440,
                w: 320,
                h: 160,
                visible: true,
                zIndex: 5,
                pinned: false,
                status: 'done',
                createdAt: 1004,
                updatedAt: 1004,
              },
              {
                sessionId: 'solo-unrelated',
                canvasId: 'default',
                title: 'Solo Agent',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                x: 840,
                y: 120,
                w: 320,
                h: 220,
                visible: true,
                zIndex: 6,
                pinned: false,
                status: 'idle',
                createdAt: 1005,
                updatedAt: 1005,
              },
            ];

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(baseSessions))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 650 });

            // 1. Verify orthogonal trunk pixels, distinct semantic colors (accent / warning / danger), and active running flow
            const initialCheck = await page.evalJson<{
              trunkPixels: number;
              waitAmberPixels: number;
              errRedPixels: number;
              runBluePixels: number;
              runningRafCalls: number;
              soloInitialOpacity: number;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for seeded tree cards');
              };
              const parentEl = await waitFor(() => document.querySelector('[data-session-id="tree-parent"]'));
              const runEl = await waitFor(() => document.querySelector('[data-session-id="tree-child-run"]'));
              const waitEl = await waitFor(() => document.querySelector('[data-session-id="tree-child-wait"]'));
              const errEl = await waitFor(() => document.querySelector('[data-session-id="tree-child-err"]'));
              const soloEl = await waitFor(() => document.querySelector('[data-session-id="solo-unrelated"]'));
              const canvas = await waitFor(() => document.querySelector('canvas.global-pulse-canvas'));
              await new Promise((r) => setTimeout(r, 180));

              const cRect = canvas.getBoundingClientRect();
              const dpr = canvas.width / Math.max(1, cRect.width);
              const ctx = canvas.getContext('2d');
              const pRect = parentEl.getBoundingClientRect();
              const rRect = runEl.getBoundingClientRect();
              const wRect = waitEl.getBoundingClientRect();
              const eRect = errEl.getBoundingClientRect();

              const sampleBox = (x, y, w, h, pred) => {
                const sx = Math.max(0, Math.floor((x - cRect.left) * dpr));
                const sy = Math.max(0, Math.floor((y - cRect.top) * dpr));
                const sw = Math.max(2, Math.ceil(w * dpr));
                const sh = Math.max(2, Math.ceil(h * dpr));
                const d = ctx.getImageData(sx, sy, sw, sh).data;
                let count = 0;
                for (let i = 0; i < d.length; i += 4) {
                  if (d[i + 3] > 20 && pred(d[i], d[i + 1], d[i + 2], d[i + 3])) count++;
                }
                return count;
              };

              // Vertical trunk corridor halfway between parent right and child column left
              const trunkX = pRect.right + (rRect.left - pRect.right) / 2;
              const trunkPixels = sampleBox(
                trunkX - 4,
                pRect.top + pRect.height / 2,
                8,
                eRect.top + eRect.height / 2 - (pRect.top + pRect.height / 2),
                () => true,
              );

              // Sample right before each child's left input edge to verify semantic color differentiation
              const runBluePixels = sampleBox(
                rRect.left - 18,
                rRect.top + rRect.height / 2 - 10,
                18,
                20,
                (r, g, b) => b > r && b > 140,
              );
              const waitAmberPixels = sampleBox(
                wRect.left - 18,
                wRect.top + wRect.height / 2 - 10,
                18,
                20,
                (r, g, b) => r > 170 && g > 110 && r > b + 40,
              );
              const errRedPixels = sampleBox(
                eRect.left - 18,
                eRect.top + eRect.height / 2 - 10,
                18,
                20,
                (r, g, b) => r > 170 && r > g + 40,
              );

              // Measure throttled rAF count while child-run is running
              let runningRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                runningRafCalls++;
                return origRaf(cb);
              };
              await new Promise((r) => setTimeout(r, 260));
              window.requestAnimationFrame = origRaf;

              return {
                trunkPixels,
                waitAmberPixels,
                errRedPixels,
                runBluePixels,
                runningRafCalls,
                soloInitialOpacity: Number(getComputedStyle(soloEl).opacity),
              };
            })()`);

            expect(initialCheck.trunkPixels).toBeGreaterThan(60);
            expect(initialCheck.runBluePixels).toBeGreaterThan(6);
            expect(initialCheck.waitAmberPixels).toBeGreaterThan(6);
            expect(initialCheck.errRedPixels).toBeGreaterThan(6);
            // Running flow is active yet throttled (well below 60fps * 0.26s = ~16 frames)
            expect(initialCheck.runningRafCalls).toBeGreaterThanOrEqual(2);
            expect(initialCheck.runningRafCalls).toBeLessThanOrEqual(12);
            expect(initialCheck.soloInitialOpacity).toBeCloseTo(1, 2);

            // 2. Finish the only running child -> rAF must stop completely (strict 0 FPS even with waiting/error/done edges)
            const idleAfterFinish = await page.evalJson<{
              runStatus: string | null;
              idleRafCalls: number;
            }>(`(async () => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: {
                  sessionId: 'tree-child-run',
                  kind: 'turnFinished',
                  stopReason: 'end_turn',
                  ts: Date.now(),
                },
              }));
              await new Promise((r) => setTimeout(r, 200));
              let idleRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                idleRafCalls++;
                return origRaf(cb);
              };
              await new Promise((r) => setTimeout(r, 260));
              window.requestAnimationFrame = origRaf;
              return {
                runStatus: document.querySelector('[data-session-id="tree-child-run"]').getAttribute('data-acp-status'),
                idleRafCalls,
              };
            })()`);
            expect(idleAfterFinish.runStatus).toBe('done');
            expect(idleAfterFinish.idleRafCalls).toBe(0);

            // 3. Spotlight & Dim Others: hovering a family card highlights entire family and dims unrelated solo card
            const waitHeaderCenter = await page.evalJson<{ x: number; y: number }>(`(() => {
              const r = document.querySelector('[data-session-id="tree-child-wait"] .acp-card-header').getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: waitHeaderCenter.x,
              y: waitHeaderCenter.y,
            });

            const spotlightSnap = await page.evalJson<{
              parentHi: string | null;
              childDoneHi: string | null;
              soloDimmedAttr: string | null;
              soloHasDimClass: boolean;
              soloOpacity: number;
              parentOpacity: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 240));
              const parentEl = document.querySelector('[data-session-id="tree-parent"]');
              const doneEl = document.querySelector('[data-session-id="tree-child-done"]');
              const soloEl = document.querySelector('[data-session-id="solo-unrelated"]');
              return {
                parentHi: parentEl.getAttribute('data-lineage-highlighted'),
                childDoneHi: doneEl.getAttribute('data-lineage-highlighted'),
                soloDimmedAttr: soloEl.getAttribute('data-lineage-dimmed'),
                soloHasDimClass: soloEl.classList.contains('acp-lineage-dimmed'),
                soloOpacity: Number(getComputedStyle(soloEl).opacity),
                parentOpacity: Number(getComputedStyle(parentEl).opacity),
              };
            })()`);
            expect(spotlightSnap.parentHi).toBe('true');
            expect(spotlightSnap.childDoneHi).toBe('true');
            expect(spotlightSnap.soloDimmedAttr).toBe('true');
            expect(spotlightSnap.soloHasDimClass).toBe(true);
            expect(spotlightSnap.soloOpacity).toBeLessThan(0.6);
            expect(spotlightSnap.soloOpacity).toBeGreaterThan(0.35);
            expect(spotlightSnap.parentOpacity).toBeCloseTo(1, 2);

            // Move pointer away -> unrelated card smoothly restores to opacity 1
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: 12,
              y: 12,
            });
            const restoredSnap = await page.evalJson<{
              soloDimmedAttr: string | null;
              soloOpacity: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 240));
              const soloEl = document.querySelector('[data-session-id="solo-unrelated"]');
              return {
                soloDimmedAttr: soloEl.getAttribute('data-lineage-dimmed'),
                soloOpacity: Number(getComputedStyle(soloEl).opacity),
              };
            })()`);
            expect(restoredSnap.soloDimmedAttr).toBeNull();
            expect(restoredSnap.soloOpacity).toBeGreaterThan(0.95);

            // 4. Live Spawn Reveal: dynamically add a new child card -> triggers spawning class then settles to 0 FPS
            const spawnSnap = await page.evalJson<{
              sawSpawningAttr: boolean;
              clearedAfterSettle: boolean;
              settledRafCalls: number;
            }>(`(async () => {
              const cur = JSON.parse(localStorage.getItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}) || '[]');
              const updated = cur.map((s) => (s.sessionId === 'tree-child-run' ? { ...s, status: 'done' } : s));
              updated.push({
                sessionId: 'tree-child-spawned',
                canvasId: 'default',
                title: 'Fresh Worker',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'tree-parent',
                x: 440,
                y: 700,
                w: 320,
                h: 140,
                visible: true,
                zIndex: 7,
                pinned: false,
                status: 'idle',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              });
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(updated));
              window.dispatchEvent(new Event('pulse-hub:preview-acp-sessions-updated'));

              let sawSpawningAttr = false;
              const pollEnd = Date.now() + 260;
              while (Date.now() < pollEnd) {
                const el = document.querySelector('[data-session-id="tree-child-spawned"]');
                if (el && el.getAttribute('data-lineage-spawning') === 'true') {
                  sawSpawningAttr = true;
                  break;
                }
                await new Promise((r) => setTimeout(r, 16));
              }

              await new Promise((r) => setTimeout(r, 460));
              const elAfter = document.querySelector('[data-session-id="tree-child-spawned"]');
              const clearedAfterSettle =
                Boolean(elAfter) && elAfter.getAttribute('data-lineage-spawning') === null;

              let settledRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                settledRafCalls++;
                return origRaf(cb);
              };
              await new Promise((r) => setTimeout(r, 220));
              window.requestAnimationFrame = origRaf;

              return { sawSpawningAttr, clearedAfterSettle, settledRafCalls };
            })()`);
            expect(spawnSnap.sawSpawningAttr).toBe(true);
            expect(spawnSnap.clearedAfterSettle).toBe(true);
            expect(spawnSnap.settledRafCalls).toBe(0);

            // 5. prefers-reduced-motion: reduce freezes running flow strictly at 0 FPS while keeping static paths visible
            await page.cdp.send('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
            });
            const reducedCheck = await page.evalJson<{
              reducedRafCalls: number;
              staticPixels: number;
            }>(`(async () => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: {
                  sessionId: 'tree-child-run',
                  kind: 'userPrompt',
                  text: 'Check reduced-motion freeze',
                  ts: Date.now(),
                },
              }));
              await new Promise((r) => setTimeout(r, 140));
              let reducedRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                reducedRafCalls++;
                return origRaf(cb);
              };
              await new Promise((r) => setTimeout(r, 240));
              window.requestAnimationFrame = origRaf;

              const canvas = document.querySelector('canvas.global-pulse-canvas');
              const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
              let staticPixels = 0;
              for (let i = 3; i < d.length; i += 4) if (d[i] > 0) staticPixels++;
              return { reducedRafCalls, staticPixels };
            })()`);
            await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });

            expect(reducedCheck.reducedRafCalls).toBe(0);
            expect(reducedCheck.staticPixels).toBeGreaterThan(80);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 860 } },
        );
      });
    },
    60000,
  );
});
