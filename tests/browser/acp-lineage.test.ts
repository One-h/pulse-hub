import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';

describe('L3: ACP Parent-Child Lineage Canvas Curves, Hover Highlight, Dispatch Pulse & Jump', () => {
  browserIt(
    'draws low-opacity lineage Bezier curves between adjacent parent/child cards, highlights family on hover/select, tracks zoom/pan, triggers dispatch pulse, and jumps across canvases with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 400 });

            // Seed default + ops canvases with parent + 2 adjacent children + archived-parent child + cross-canvas child
            const canvases = [
              { id: 'default', name: '默认画布', sortOrder: 0 },
              { id: 'ops', name: 'Ops Board', sortOrder: 1 },
            ];
            const sessions = [
              {
                sessionId: 'parent-lead',
                canvasId: 'default',
                title: 'Lead Architect',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                x: 60,
                y: 80,
                w: 360,
                h: 280,
                visible: true,
                zIndex: 1,
                pinned: false,
                status: 'idle',
                createdAt: 1000,
                updatedAt: 1000,
              },
              {
                sessionId: 'child-api',
                canvasId: 'default',
                title: 'API Worker',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'parent-lead',
                x: 460,
                y: 80,
                w: 360,
                h: 280,
                visible: true,
                zIndex: 2,
                pinned: false,
                status: 'idle',
                createdAt: 1001,
                updatedAt: 1001,
              },
              {
                sessionId: 'child-ui',
                canvasId: 'default',
                title: 'UI Worker',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'parent-lead',
                x: 460,
                y: 420,
                w: 360,
                h: 280,
                visible: true,
                zIndex: 3,
                pinned: false,
                status: 'idle',
                createdAt: 1002,
                updatedAt: 1002,
              },
              {
                sessionId: 'parent-arch',
                canvasId: 'default',
                title: 'Archived Root',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                x: 60,
                y: 80,
                w: 360,
                h: 280,
                visible: false,
                archived: true,
                archivedAt: 900,
                zIndex: 1,
                pinned: false,
                status: 'idle',
                createdAt: 900,
                updatedAt: 900,
              },
              {
                sessionId: 'child-from-arch',
                canvasId: 'default',
                title: 'Legacy Audit',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'parent-arch',
                x: 60,
                y: 420,
                w: 360,
                h: 280,
                visible: true,
                zIndex: 4,
                pinned: false,
                status: 'idle',
                createdAt: 1003,
                updatedAt: 1003,
              },
              {
                sessionId: 'child-cross',
                canvasId: 'ops',
                title: 'Ops Responder',
                engine: 'codex',
                cwd: '/tmp/workspace/pulse-hub',
                parentSessionId: 'parent-lead',
                x: 60,
                y: 80,
                w: 360,
                h: 280,
                visible: true,
                zIndex: 1,
                pinned: false,
                status: 'idle',
                createdAt: 1004,
                updatedAt: 1004,
              },
            ];

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(sessions))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 700 });

            // 1. Verify cards, parent/child badges, bilingual-safe selectors, and resting low-opacity Bezier canvas pixels
            const initial = await page.evalJson<{
              parentBadge: string;
              child1LinkTag: string;
              child1LinkText: string;
              archLinkTag: string;
              archLinkText: string;
              restPixels: number;
              restAlphaSum: number;
              connectorBoxPixels: number;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for seeded ACP lineage cards');
              };
              const parentCard = await waitFor(() => document.querySelector('[data-session-id="parent-lead"]'));
              const child1 = await waitFor(() => document.querySelector('[data-session-id="child-api"]'));
              const archChild = await waitFor(() => document.querySelector('[data-session-id="child-from-arch"]'));
              const pulseCanvas = await waitFor(() => document.querySelector('canvas.global-pulse-canvas'));
              await new Promise((r) => setTimeout(r, 220));

              const parentBadge = parentCard.querySelector('[data-testid="acp-lineage-children-count"]');
              const child1Link = child1.querySelector('[data-testid="acp-lineage-parent-link"]');
              const archLink = archChild.querySelector('[data-testid="acp-lineage-parent-link"]');

              const canvasRect = pulseCanvas.getBoundingClientRect();
              const dpr = pulseCanvas.width / Math.max(1, canvasRect.width);
              const ctx = pulseCanvas.getContext('2d');
              const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let restPixels = 0;
              let restAlphaSum = 0;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 0) {
                  restPixels++;
                  restAlphaSum += data[i];
                }
              }

              // Sample right between parentCard right edge and child1 left edge to prove endpoints connect the actual cards
              const pRect = parentCard.getBoundingClientRect();
              const cRect = child1.getBoundingClientRect();
              const gapLeft = Math.max(0, Math.floor((pRect.right - canvasRect.left - 4) * dpr));
              const gapTop = Math.max(0, Math.floor((Math.min(pRect.top, cRect.top) - canvasRect.top - 40) * dpr));
              const gapW = Math.max(8, Math.ceil((cRect.left - pRect.right + 8) * dpr));
              const gapH = Math.max(40, Math.ceil((Math.max(pRect.bottom, cRect.bottom) - Math.min(pRect.top, cRect.top) + 40) * dpr));
              const gapData = ctx.getImageData(gapLeft, gapTop, gapW, gapH).data;
              let connectorBoxPixels = 0;
              for (let i = 3; i < gapData.length; i += 4) {
                if (gapData[i] > 0) connectorBoxPixels++;
              }

              return {
                parentBadge: parentBadge ? parentBadge.textContent.trim() : '',
                child1LinkTag: child1Link ? child1Link.tagName.toLowerCase() : '',
                child1LinkText: child1Link ? child1Link.textContent.trim() : '',
                archLinkTag: archLink ? archLink.tagName.toLowerCase() : '',
                archLinkText: archLink ? archLink.textContent.trim() : '',
                restPixels,
                restAlphaSum,
                connectorBoxPixels,
              };
            })()`);

            expect(initial.parentBadge).toMatch(/^(子会话 3|3 sub-sessions)$/);
            expect(initial.child1LinkTag).toBe('button');
            expect(initial.child1LinkText).toMatch(/(来自|From) · Lead Architect/);
            expect(initial.archLinkTag).toBe('span');
            expect(initial.archLinkText).toMatch(/(已归档|Archived)/);
            expect(initial.restPixels).toBeGreaterThan(40);
            expect(initial.connectorBoxPixels).toBeGreaterThan(8);

            // 2. Hover child-api via real mouseMoved event -> whole parent+siblings family lights up and canvas lines brighten
            const child1Center = await page.evalJson<{ x: number; y: number }>(`(() => {
              const r = document.querySelector('[data-session-id="child-api"] .acp-card-header').getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: child1Center.x,
              y: child1Center.y,
            });

            const hovered = await page.evalJson<{
              parentHi: string | null;
              child1Hi: string | null;
              child2Hi: string | null;
              archChildHi: string | null;
              alphaSum: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 260));
              const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
              const data = pulseCanvas.getContext('2d').getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let alphaSum = 0;
              for (let i = 3; i < data.length; i += 4) alphaSum += data[i];
              return {
                parentHi: document.querySelector('[data-session-id="parent-lead"]').getAttribute('data-lineage-highlighted'),
                child1Hi: document.querySelector('[data-session-id="child-api"]').getAttribute('data-lineage-highlighted'),
                child2Hi: document.querySelector('[data-session-id="child-ui"]').getAttribute('data-lineage-highlighted'),
                archChildHi: document.querySelector('[data-session-id="child-from-arch"]').getAttribute('data-lineage-highlighted'),
                alphaSum,
              };
            })()`);
            expect(hovered.parentHi).toBe('true');
            expect(hovered.child1Hi).toBe('true');
            expect(hovered.child2Hi).toBe('true');
            expect(hovered.archChildHi).toBeNull();
            expect(hovered.alphaSum).toBeGreaterThan(initial.restAlphaSum * 1.6);

            // Move pointer off cards -> highlight fades back cleanly
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: 12,
              y: 12,
            });
            const unhovered = await page.evalJson<{
              parentHi: string | null;
              alphaSum: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 260));
              const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
              const data = pulseCanvas.getContext('2d').getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
              let alphaSum = 0;
              for (let i = 3; i < data.length; i += 4) alphaSum += data[i];
              return {
                parentHi: document.querySelector('[data-session-id="parent-lead"]').getAttribute('data-lineage-highlighted'),
                alphaSum,
              };
            })()`);
            expect(unhovered.parentHi).toBeNull();
            expect(unhovered.alphaSum).toBeLessThan(hovered.alphaSum * 0.6);

            // Click child-api header -> selects child-api and highlights whole lineage family, then assert 0 FPS idle once settled
            const clickSelectCenter = await page.evalJson<{ x: number; y: number }>(`(() => {
              const r = document.querySelector('[data-session-id="child-api"] .acp-card-header').getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: clickSelectCenter.x,
              y: clickSelectCenter.y,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: clickSelectCenter.x,
              y: clickSelectCenter.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: clickSelectCenter.x,
              y: clickSelectCenter.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: 12,
              y: 12,
            });

            const selectedAndIdle = await page.evalJson<{
              child1Selected: string | null;
              parentHi: string | null;
              child2Hi: string | null;
              idleRafCalls: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 260));
              let idleRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                idleRafCalls++;
                return origRaf(cb);
              };
              await new Promise((r) => setTimeout(r, 220));
              window.requestAnimationFrame = origRaf;
              return {
                child1Selected: document.querySelector('[data-session-id="child-api"]').getAttribute('data-selected'),
                parentHi: document.querySelector('[data-session-id="parent-lead"]').getAttribute('data-lineage-highlighted'),
                child2Hi: document.querySelector('[data-session-id="child-ui"]').getAttribute('data-lineage-highlighted'),
                idleRafCalls,
              };
            })()`);
            expect(selectedAndIdle.child1Selected).toBe('true');
            expect(selectedAndIdle.parentHi).toBe('true');
            expect(selectedAndIdle.child2Hi).toBe('true');
            expect(selectedAndIdle.idleRafCalls).toBe(0);

            // 3. Topology toggle OFF clears lineage canvas -> ON restores lineage canvas
            const toggleSnap = await page.evalJson<{ offPixels: number; onPixels: number }>(`(async () => {
              const toggle = document.querySelector('[data-pulse-topology-toggle="true"]');
              const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
              const count = () => {
                const d = pulseCanvas.getContext('2d').getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
                let n = 0;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
                return n;
              };
              toggle.click();
              await new Promise((r) => setTimeout(r, 120));
              const offPixels = count();
              toggle.click();
              await new Promise((r) => setTimeout(r, 120));
              const onPixels = count();
              return { offPixels, onPixels };
            })()`);
            expect(toggleSnap.offPixels).toBe(0);
            expect(toggleSnap.onPixels).toBeGreaterThan(40);

            // 4. Trigger acp_send dispatch event in preview mode -> bright fiber-optic pulse beam -> settles back cleanly
            const dispatchSnap = await page.evalJson<{ peakPixels: number; settledPixels: number }>(`(async () => {
              const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
              const count = () => {
                const d = pulseCanvas.getContext('2d').getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
                let n = 0;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
                return n;
              };
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: {
                  sessionId: 'child-api',
                  kind: 'userPrompt',
                  text: 'Verify lineage dispatch pulse',
                  source: { kind: 'acp_send', sessionId: 'parent-lead', label: 'Lead Architect' },
                  ts: Date.now(),
                },
              }));
              let peakPixels = 0;
              const end = Date.now() + 500;
              while (Date.now() < end) {
                peakPixels = Math.max(peakPixels, count());
                await new Promise((r) => setTimeout(r, 25));
              }
              await new Promise((r) => setTimeout(r, 950));
              const settledPixels = count();
              return { peakPixels, settledPixels };
            })()`);
            expect(dispatchSnap.peakPixels).toBeGreaterThan(initial.restPixels + 30);
            expect(dispatchSnap.settledPixels).toBeGreaterThan(40);
            expect(dispatchSnap.settledPixels).toBeLessThan(dispatchSnap.peakPixels);

            // 5. Blank-canvas drag pan + Ctrl-wheel zoom shift cards & canvas curves stay glued to moved renderedBox
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: 960,
              y: 200,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: 960,
              y: 200,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: 800,
              y: 260,
              button: 'left',
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: 800,
              y: 260,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 800,
              y: 260,
              modifiers: 2,
              deltaX: 0,
              deltaY: -120,
            });
            const pannedLineCheck = await page.evalJson<{
              parentLeftAfterPan: number;
              pannedConnectorPixels: number;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 140));
              const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
              const canvasRect = pulseCanvas.getBoundingClientRect();
              const dpr = pulseCanvas.width / Math.max(1, canvasRect.width);
              const parentRect = document.querySelector('[data-session-id="parent-lead"]').getBoundingClientRect();
              const childRect = document.querySelector('[data-session-id="child-api"]').getBoundingClientRect();
              const gapLeft = Math.max(0, Math.floor((parentRect.right - canvasRect.left - 4) * dpr));
              const gapTop = Math.max(0, Math.floor((Math.min(parentRect.top, childRect.top) - canvasRect.top - 40) * dpr));
              const gapW = Math.max(8, Math.ceil((childRect.left - parentRect.right + 8) * dpr));
              const gapH = Math.max(40, Math.ceil((Math.max(parentRect.bottom, childRect.bottom) - Math.min(parentRect.top, childRect.top) + 40) * dpr));
              const gapData = pulseCanvas.getContext('2d').getImageData(gapLeft, gapTop, gapW, gapH).data;
              let pannedConnectorPixels = 0;
              for (let i = 3; i < gapData.length; i += 4) {
                if (gapData[i] > 0) pannedConnectorPixels++;
              }
              return {
                parentLeftAfterPan: parentRect.left,
                pannedConnectorPixels,
              };
            })()`);
            expect(pannedLineCheck.parentLeftAfterPan).toBeLessThan(-20);
            expect(pannedLineCheck.pannedConnectorPixels).toBeGreaterThan(8);

            const sameJump = await page.evalJson<{
              centerXDiff: number;
              parentSelected: string | null;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 60));
              const btn = document.querySelector('[data-session-id="child-api"] [data-testid="acp-lineage-parent-link"]');
              btn.click();
              await new Promise((r) => setTimeout(r, 340));
              const parent = document.querySelector('[data-session-id="parent-lead"]');
              const r = parent.getBoundingClientRect();
              const centerX = r.left + r.width / 2;
              return {
                centerXDiff: Math.abs(centerX - window.innerWidth / 2),
                parentSelected: parent.getAttribute('data-selected'),
              };
            })()`);
            expect(sameJump.centerXDiff).toBeLessThan(35);
            expect(sameJump.parentSelected).toBe('true');

            // Switch to Ops Board canvas and click cross-canvas child's parent link -> jumps back to default & selects parent-lead
            const crossJump = await page.evalJson<{
              opsChildParentStatus: string | null;
              opsChildLinkText: string;
              returnedParentVisible: boolean;
              returnedParentSelected: string | null;
              returnedCenterXDiff: number;
            }>(`(async () => {
              const tabs = Array.from(document.querySelectorAll('.canvas-tab-btn'));
              const opsTab = tabs.find((el) => el.textContent.includes('Ops Board'));
              opsTab.click();
              await new Promise((r) => setTimeout(r, 220));
              const crossLink = document.querySelector('[data-session-id="child-cross"] [data-testid="acp-lineage-parent-link"]');
              const opsChildParentStatus = crossLink.getAttribute('data-parent-status');
              const opsChildLinkText = crossLink.textContent.trim();
              crossLink.click();
              await new Promise((r) => setTimeout(r, 360));
              const parent = document.querySelector('[data-session-id="parent-lead"]');
              const r = parent ? parent.getBoundingClientRect() : null;
              return {
                opsChildParentStatus,
                opsChildLinkText,
                returnedParentVisible: Boolean(parent),
                returnedParentSelected: parent ? parent.getAttribute('data-selected') : null,
                returnedCenterXDiff: r ? Math.abs(r.left + r.width / 2 - window.innerWidth / 2) : 9999,
              };
            })()`);
            expect(crossJump.opsChildParentStatus).toBe('cross-canvas');
            expect(crossJump.opsChildLinkText).toMatch(/(来自|From) · Lead Architect/);
            expect(crossJump.returnedParentVisible).toBe(true);
            expect(crossJump.returnedParentSelected).toBe('true');
            expect(crossJump.returnedCenterXDiff).toBeLessThan(35);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    60000,
  );
});
