import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer, type HeadlessPageSession } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_VIEWPORTS_BY_CANVAS_KEY = 'pulse-hub:preview:viewports-by-canvas';

async function captureScreenshotIfEnabled(page: HeadlessPageSession, fileName: string) {
  if (process.env.CAPTURE_ISSUE_308_SCREENSHOTS !== '1') return;
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
  })) as { data: string };
  fs.writeFileSync(path.join(outDir, fileName), Buffer.from(shot.data, 'base64'));
}

describe('L3: ACP Create/Restore Viewport-First Placement, Smooth Locate & Composer Focus (Issue #308)', () => {
  browserIt(
    'places new ACP card in remote viewport with focus (A), smoothly pans & highlights when viewport is full (B), and locates restored offscreen archived session (C) with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 650 });

            // ================================================================
            // Scenario A: Remote viewport with available space -> lands directly
            // inside visible viewport, zero overlap, highlighted, composer focused
            // ================================================================
            const scenarioA = await page.evalJson<{
              createdId: string;
              cardLeftWorld: number;
              cardTopWorld: number;
              fullyInsideCanvas: boolean;
              clearOfDocks: boolean;
              overlapsExistingRemoteCard: boolean;
              viewportUnchanged: boolean;
              highlighted: boolean;
              composerFocused: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const now = Date.now();
              const makeCard = (id, x, y, extra = {}) => ({
                sessionId: id,
                canvasId: 'default',
                title: id,
                engine: 'claude',
                command: null,
                args: [],
                cwd: '/tmp/workspace/pulse-hub',
                remoteSessionId: null,
                model: 'claude-sonnet-4-5',
                modelId: 'claude-sonnet-4-5',
                systemPrompt: null,
                parentSessionId: null,
                archived: false,
                x,
                y,
                w: 380,
                h: 460,
                visible: true,
                zIndex: 2,
                pinned: false,
                status: 'idle',
                lastError: null,
                permissionMode: 'ask',
                autoDeliverArtifacts: false,
                timeline: [],
                archivedAt: null,
                createdAt: now,
                updatedAt: now,
                ...extra,
              });

              const seeded = [];
              // Dense cluster near world origin (simulating 12+ cards on a large canvas)
              for (let i = 0; i < 12; i += 1) {
                seeded.push(makeCard('origin-acp-' + i, 60 + (i % 3) * 420, 80 + Math.floor(i / 3) * 520));
              }
              // One existing card on the left side of the remote viewport so we verify zero overlap
              seeded.push(makeCard('remote-left-card', 1820, 2480));

              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify([
                { id: 'default', name: 'Workspace', sortOrder: 0 },
              ]));
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify({
                default: [],
              }));
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seeded));
              localStorage.setItem(${JSON.stringify(PREVIEW_VIEWPORTS_BY_CANVAS_KEY)}, JSON.stringify({
                default: { offsetX: -1800, offsetY: -2400, scale: 1 },
              }));
              return true;
            })()`);
            expect(scenarioA).toBe(true);

            await page.reload({ waitAfterLoadMs: 700 });

            const resultA = await page.evalJson<{
              createdId: string;
              cardLeftWorld: number;
              cardTopWorld: number;
              fullyInsideCanvas: boolean;
              clearOfDocks: boolean;
              overlapsExistingRemoteCard: boolean;
              viewportUnchanged: boolean;
              highlighted: boolean;
              composerFocused: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const stageBefore = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';
              const existingIds = new Set(
                Array.from(document.querySelectorAll('.acp-session-card')).map((el) =>
                  el.getAttribute('data-session-id'),
                ),
              );

              // Open Add Card popover via Cmd+N and create ACP card
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(140);

              const titleInput = document.querySelector('[data-testid="acp-title-input"]');
              if (titleInput) {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(titleInput, 'Remote Viewport Session');
                titleInput.dispatchEvent(new Event('input', { bubbles: true }));
              }
              await sleep(40);
              document.querySelector('.add-card-acp-section button[type="submit"]')?.click();
              await sleep(220);

              const cards = Array.from(document.querySelectorAll('.acp-session-card'));
              const newCard = cards.find((el) => !existingIds.has(el.getAttribute('data-session-id')));
              const remoteLeft = document.querySelector('.acp-session-card[data-session-id="remote-left-card"]');
              const canvasRect = document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect();
              const hudRect = document.querySelector('.hud-dock')?.getBoundingClientRect();
              const dockRect = document.querySelector('.bottom-dock')?.getBoundingClientRect();
              const stageAfter = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';

              if (!newCard || !canvasRect) {
                return {
                  createdId: '',
                  cardLeftWorld: 0,
                  cardTopWorld: 0,
                  fullyInsideCanvas: false,
                  clearOfDocks: false,
                  overlapsExistingRemoteCard: true,
                  viewportUnchanged: false,
                  highlighted: false,
                  composerFocused: false,
                };
              }

              const rect = newCard.getBoundingClientRect();
              const leftRect = remoteLeft?.getBoundingClientRect();
              const overlapsExistingRemoteCard = Boolean(
                leftRect &&
                  rect.left < leftRect.right - 1 &&
                  rect.right > leftRect.left + 1 &&
                  rect.top < leftRect.bottom - 1 &&
                  rect.bottom > leftRect.top + 1,
              );

              const fullyInsideCanvas =
                rect.left >= canvasRect.left - 1 &&
                rect.top >= canvasRect.top - 1 &&
                rect.right <= canvasRect.right + 1 &&
                rect.bottom <= canvasRect.bottom + 1;

              const clearOfDocks =
                (!hudRect || rect.top >= hudRect.bottom - 2) &&
                (!dockRect || rect.bottom <= dockRect.top + 2);

              const composer = newCard.querySelector('.acp-composer-input');
              const composerFocused = Boolean(composer && document.activeElement === composer);

              return {
                createdId: newCard.getAttribute('data-session-id') ?? '',
                cardLeftWorld: Number.parseFloat(newCard.style.left || '0'),
                cardTopWorld: Number.parseFloat(newCard.style.top || '0'),
                fullyInsideCanvas,
                clearOfDocks,
                overlapsExistingRemoteCard,
                viewportUnchanged: stageBefore === stageAfter,
                highlighted: newCard.getAttribute('data-locate-highlighted') === 'true',
                composerFocused,
              };
            })()`);

            await captureScreenshotIfEnabled(page, 'issue-308-remote-viewport-create-focus.png');

            expect(resultA.createdId).not.toBe('');
            expect(resultA.cardLeftWorld).toBeGreaterThanOrEqual(1800);
            expect(resultA.cardTopWorld).toBeGreaterThanOrEqual(2400);
            expect(resultA.fullyInsideCanvas).toBe(true);
            expect(resultA.clearOfDocks).toBe(true);
            expect(resultA.overlapsExistingRemoteCard).toBe(false);
            expect(resultA.viewportUnchanged).toBe(true);
            expect(resultA.highlighted).toBe(true);
            expect(resultA.composerFocused).toBe(true);

            // ================================================================
            // Scenario B: Packed viewport -> places right outside viewport edge,
            // smoothly pans viewport to bring new card fully in view, highlights,
            // and auto-focuses composer input
            // ================================================================
            await page.evalJson(`(() => {
              const now = Date.now();
              const makeCard = (id, x, y, extra = {}) => ({
                sessionId: id,
                canvasId: 'default',
                title: id,
                engine: 'codex',
                command: null,
                args: [],
                cwd: '/tmp/workspace/pulse-hub',
                remoteSessionId: null,
                model: 'gpt-5.4',
                modelId: 'gpt-5.4',
                systemPrompt: null,
                parentSessionId: null,
                archived: false,
                x,
                y,
                w: 380,
                h: 500,
                visible: true,
                zIndex: 2,
                pinned: false,
                status: 'idle',
                lastError: null,
                permissionMode: 'ask',
                autoDeliverArtifacts: false,
                timeline: [],
                archivedAt: null,
                createdAt: now,
                updatedAt: now,
                ...extra,
              });

              // Pack the entire 1440x900 remote viewport (safe area ~1440x740 starting at x=1800, y=2464)
              // with 4 wide columns so no 382x492 card can fit inside the viewport.
              const packed = [
                makeCard('packed-col-1', 1800, 2480, { w: 340, h: 520 }),
                makeCard('packed-col-2', 2160, 2480, { w: 340, h: 520 }),
                makeCard('packed-col-3', 2520, 2480, { w: 340, h: 520 }),
                makeCard('packed-col-4', 2880, 2480, { w: 360, h: 520 }),
              ];

              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(packed));
              localStorage.setItem(${JSON.stringify(PREVIEW_VIEWPORTS_BY_CANVAS_KEY)}, JSON.stringify({
                default: { offsetX: -1800, offsetY: -2400, scale: 1 },
              }));
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 700 });

            const resultB = await page.evalJson<{
              createdId: string;
              cardLeftWorld: number;
              cardTopWorld: number;
              viewportPanned: boolean;
              fullyInsideCanvas: boolean;
              highlighted: boolean;
              composerFocused: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const stageBefore = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';
              const existingIds = new Set(
                Array.from(document.querySelectorAll('.acp-session-card')).map((el) =>
                  el.getAttribute('data-session-id'),
                ),
              );

              // Open Add Card popover via dock button and submit
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              await sleep(140);
              const titleInput = document.querySelector('[data-testid="acp-title-input"]');
              if (titleInput) {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(titleInput, 'Overflow Smooth Locate');
                titleInput.dispatchEvent(new Event('input', { bubbles: true }));
              }
              await sleep(40);
              document.querySelector('.add-card-acp-section button[type="submit"]')?.click();
              // Wait for 250ms smooth viewport animation to settle
              await sleep(420);

              const cards = Array.from(document.querySelectorAll('.acp-session-card'));
              const newCard = cards.find((el) => !existingIds.has(el.getAttribute('data-session-id')));
              const canvasRect = document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect();
              const stageAfter = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';

              if (!newCard || !canvasRect) {
                return {
                  createdId: '',
                  cardLeftWorld: 0,
                  cardTopWorld: 0,
                  viewportPanned: false,
                  fullyInsideCanvas: false,
                  highlighted: false,
                  composerFocused: false,
                };
              }

              const rect = newCard.getBoundingClientRect();
              const fullyInsideCanvas =
                rect.left >= canvasRect.left - 1 &&
                rect.top >= canvasRect.top - 1 &&
                rect.right <= canvasRect.right + 1 &&
                rect.bottom <= canvasRect.bottom + 1;

              const composer = newCard.querySelector('.acp-composer-input');
              const composerFocused = Boolean(composer && document.activeElement === composer);

              return {
                createdId: newCard.getAttribute('data-session-id') ?? '',
                cardLeftWorld: Number.parseFloat(newCard.style.left || '0'),
                cardTopWorld: Number.parseFloat(newCard.style.top || '0'),
                viewportPanned: stageBefore !== stageAfter,
                fullyInsideCanvas,
                highlighted: newCard.getAttribute('data-locate-highlighted') === 'true',
                composerFocused,
              };
            })()`);

            await captureScreenshotIfEnabled(
              page,
              'issue-308-full-viewport-smooth-locate-highlight.png',
            );

            expect(resultB.createdId).not.toBe('');
            // Must land near the remote packed viewport (not thrown back to origin 60, 80)
            expect(resultB.cardLeftWorld).toBeGreaterThanOrEqual(1300);
            expect(resultB.cardTopWorld).toBeGreaterThanOrEqual(1800);
            expect(resultB.viewportPanned).toBe(true);
            expect(resultB.fullyInsideCanvas).toBe(true);
            expect(resultB.highlighted).toBe(true);
            expect(resultB.composerFocused).toBe(true);

            // ================================================================
            // Scenario C: Restore offscreen archived ACP session -> smoothly
            // pans viewport to bring the restored card fully into view & highlights
            // ================================================================
            await page.evalJson(`(() => {
              const now = Date.now();
              const sessions = [
                {
                  sessionId: 'remote-anchor',
                  canvasId: 'default',
                  title: 'Remote Active Card',
                  engine: 'claude',
                  command: null,
                  args: [],
                  cwd: '/tmp/workspace/pulse-hub',
                  remoteSessionId: null,
                  model: 'claude-sonnet-4-5',
                  modelId: 'claude-sonnet-4-5',
                  systemPrompt: null,
                  parentSessionId: null,
                  archived: false,
                  x: 2600,
                  y: 2200,
                  w: 380,
                  h: 460,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                  status: 'idle',
                  lastError: null,
                  permissionMode: 'ask',
                  autoDeliverArtifacts: false,
                  timeline: [],
                  archivedAt: null,
                  createdAt: now,
                  updatedAt: now,
                },
                {
                  sessionId: 'archived-offscreen-card',
                  canvasId: 'default',
                  title: 'Archived Origin Session',
                  engine: 'claude',
                  command: null,
                  args: [],
                  cwd: '/tmp/workspace/pulse-hub',
                  remoteSessionId: null,
                  model: 'claude-sonnet-4-5',
                  modelId: 'claude-sonnet-4-5',
                  systemPrompt: null,
                  parentSessionId: null,
                  archived: true,
                  x: 80,
                  y: 120,
                  w: 380,
                  h: 460,
                  visible: false,
                  zIndex: 1,
                  pinned: false,
                  status: 'idle',
                  lastError: null,
                  permissionMode: 'ask',
                  autoDeliverArtifacts: false,
                  timeline: [],
                  archivedAt: now - 60000,
                  createdAt: now - 120000,
                  updatedAt: now - 60000,
                },
              ];

              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(sessions));
              localStorage.setItem(${JSON.stringify(PREVIEW_VIEWPORTS_BY_CANVAS_KEY)}, JSON.stringify({
                default: { offsetX: -2400, offsetY: -2100, scale: 1 },
              }));
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 700 });

            const resultC = await page.evalJson<{
              restoredVisible: boolean;
              viewportPanned: boolean;
              fullyInsideCanvas: boolean;
              highlighted: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const stageBefore = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';

              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              await sleep(140);

              const archivedRow = document.querySelector(
                '[data-testid="acp-archived-item"][data-session-id="archived-offscreen-card"]',
              );
              archivedRow?.querySelector('[data-testid="acp-restore-session-btn"]')?.click();
              await sleep(420);

              const restoredCard = document.querySelector(
                '.acp-session-card[data-session-id="archived-offscreen-card"]',
              );
              const canvasRect = document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect();
              const stageAfter = document.querySelector('.hybrid-canvas-stage')?.style.transform ?? '';

              if (!restoredCard || !canvasRect) {
                return {
                  restoredVisible: false,
                  viewportPanned: false,
                  fullyInsideCanvas: false,
                  highlighted: false,
                };
              }

              const rect = restoredCard.getBoundingClientRect();
              return {
                restoredVisible: true,
                viewportPanned: stageBefore !== stageAfter,
                fullyInsideCanvas:
                  rect.left >= canvasRect.left - 1 &&
                  rect.top >= canvasRect.top - 1 &&
                  rect.right <= canvasRect.right + 1 &&
                  rect.bottom <= canvasRect.bottom + 1,
                highlighted: restoredCard.getAttribute('data-locate-highlighted') === 'true',
              };
            })()`);

            await captureScreenshotIfEnabled(page, 'issue-308-restore-archived-locate.png');

            expect(resultC.restoredVisible).toBe(true);
            expect(resultC.viewportPanned).toBe(true);
            expect(resultC.fullyInsideCanvas).toBe(true);
            expect(resultC.highlighted).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60000,
  );
});
