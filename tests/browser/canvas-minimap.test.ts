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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_225_EVIDENCE === '1';

async function maybeCaptureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

async function seedMinimapWorkspace(
  page: HeadlessPageSession,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: ${JSON.stringify(locale)},
    }));
    localStorage.setItem('pulse-hub:theme-id', 'obsidian');
    localStorage.setItem('pulse-hub:developer-mode', 'false');
    localStorage.setItem('pulse-hub:minimap-visible', 'true');
    localStorage.setItem('pulse-hub:minimap-collapsed', 'false');
    localStorage.setItem(
      'pulse-hub:preview:viewports-by-canvas',
      JSON.stringify({ default: { offsetX: 0, offsetY: 0, scale: 1 } }),
    );

    const canvases = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
    ];
    localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify(canvases));

    const artifactPr = {
      package: {
        manifest: {
          schemaVersion: '1.0.0',
          id: 'com.pulsehub.artifact.pr-minimap-225',
          name: 'PR #225 画布小地图',
          version: '1.0.0',
          author: 'Pulse Hub',
          renderer: 'schema',
          topics: [],
          defaultSize: { w: 400, h: 240 },
          permissions: { network: [] },
          sources: [],
          actions: [],
          artifact: {
            kind: 'pr',
            artifactId: 'pr-minimap-225',
            sourceSessionId: 'acp-offscreen-waiting',
            version: 1,
          },
        },
        logicJs: 'export function onEvent(e, s) { return s; }',
      },
      state: {
        widgetId: 'com.pulsehub.artifact.pr-minimap-225',
        state: {
          title: 'PR #225 画布小地图',
          summary: '支持点击跳转、拖动视口框与离屏待处理指示',
          number: 225,
          status: 'open',
          branch: 'feat/issue-225-canvas-minimap',
          base: 'main',
        },
        updatedAt: 1700000020000,
      },
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([artifactPr.package]),
    );
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        [artifactPr.state.widgetId]: artifactPr.state.state,
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.pulse-radar',
          x: 60,
          y: 90,
          w: 340,
          h: 210,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.pr-minimap-225',
          x: 450,
          y: 90,
          w: 400,
          h: 240,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.service-metrics',
          x: 920,
          y: 90,
          w: 300,
          h: 180,
          visible: true,
          zIndex: 5,
          pinned: true,
        },
      ],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const now = Date.now();
    const acpSessions = [
      {
        sessionId: 'acp-visible-idle',
        canvasId: 'default',
        title: '巡查总控台',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        x: 60,
        y: 350,
        w: 380,
        h: 280,
        visible: true,
        zIndex: 3,
        pinned: false,
        status: 'done',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 80000,
        updatedAt: now - 3000,
      },
      {
        sessionId: 'acp-offscreen-waiting',
        canvasId: 'default',
        title: '权限待审批会话',
        engine: 'codex',
        cwd: '~/workspace/release-guard',
        x: 1960,
        y: 120,
        w: 380,
        h: 300,
        visible: true,
        zIndex: 4,
        pinned: false,
        status: 'waiting',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 60000,
        updatedAt: now - 1000,
      },
      {
        sessionId: 'acp-offscreen-running',
        canvasId: 'default',
        title: '后台回归验证',
        engine: 'claude',
        cwd: '~/workspace/ci-runner',
        x: 1620,
        y: 1060,
        w: 380,
        h: 300,
        visible: true,
        zIndex: 4,
        pinned: false,
        status: 'running',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 40000,
        updatedAt: now - 500,
      },
    ];
    localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(acpSessions));
    return true;
  })()`);
}

async function readStageTransform(page: HeadlessPageSession): Promise<{
  offsetX: number;
  offsetY: number;
  scale: number;
}> {
  return page.evalJson(`(() => {
    const stage = document.querySelector('.hybrid-canvas-stage');
    const transform = stage ? stage.style.transform : '';
    const match = transform.match(/translate3d\\(([-\\d.]+)px,\\s*([-\\d.]+)px,\\s*0(?:px)?\\)\\s*scale\\(([-\\d.]+)\\)/);
    if (!match) {
      return { offsetX: 0, offsetY: 0, scale: 1 };
    }
    return {
      offsetX: Number(match[1]),
      offsetY: Number(match[2]),
      scale: Number(match[3]),
    };
  })()`);
}

async function dispatchMouseClick(
  page: HeadlessPageSession,
  x: number,
  y: number,
): Promise<void> {
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0,
  });
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await sleep(30);
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

async function dispatchMouseDrag(
  page: HeadlessPageSession,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  steps = 6,
): Promise<void> {
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: fromX,
    y: fromY,
    button: 'none',
    buttons: 0,
  });
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: fromX,
    y: fromY,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    const ratio = i / steps;
    await page.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: fromX + (toX - fromX) * ratio,
      y: fromY + (toY - fromY) * ratio,
      button: 'left',
      buttons: 1,
    });
    await sleep(16);
  }
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: toX,
    y: toY,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

async function dispatchKey(
  page: HeadlessPageSession,
  key: string,
  opts: { code?: string; metaKey?: boolean; ctrlKey?: boolean; targetSelector?: string } = {},
): Promise<void> {
  await page.evalJson(`(() => {
    const target = ${
      opts.targetSelector
        ? `document.querySelector(${JSON.stringify(opts.targetSelector)}) || window`
        : 'window'
    };
    target.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)},
      code: ${JSON.stringify(opts.code ?? '')},
      metaKey: ${Boolean(opts.metaKey)},
      ctrlKey: ${Boolean(opts.ctrlKey)},
      bubbles: true,
      cancelable: true,
    }));
    return true;
  })()`);
}

async function setInputValue(
  page: HeadlessPageSession,
  selector: string,
  value: string,
): Promise<void> {
  await page.evalJson(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('Input not found: ' + ${JSON.stringify(selector)});
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    proto.set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
}

describe('Tier 2 Browser E2E: Canvas Minimap & Offscreen Status Indicator (Issue #225)', () => {
  browserIt(
    'renders bottom-right minimap with semantic tones, avoids dock/drawer, supports click jump, viewport drag, offscreen fly-to, collapse persistence, and Cmd+K toggle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap"]'))`,
              12_000,
            );
            await seedMinimapWorkspace(page, 'zh-CN');
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap-surface"]'))`,
              12_000,
            );
            await sleep(450);

            // 1. Verify initial minimap projection, semantic tones, pinned exclusion, and BottomDock clearance
            const initialMetrics = await page.evalJson<{
              surfaceW: number;
              surfaceH: number;
              minimapBottom: number;
              dockTop: number;
              cards: Array<{ id: string; kind: string; tone: string; offscreen: string }>;
              offscreenAttention: string;
              offscreenRunning: string;
              badgeText: string;
            }>(`(() => {
              const minimap = document.querySelector('[data-testid="canvas-minimap"]');
              const surface = document.querySelector('[data-testid="canvas-minimap-surface"]');
              const dock = document.querySelector('.bottom-dock');
              const badge = document.querySelector('[data-testid="canvas-minimap-offscreen-badge"]');
              const cards = Array.from(document.querySelectorAll('[data-testid="canvas-minimap-card"]'))
                .map((el) => ({
                  id: el.getAttribute('data-card-id') || '',
                  kind: el.getAttribute('data-card-kind') || '',
                  tone: el.getAttribute('data-card-tone') || '',
                  offscreen: el.getAttribute('data-offscreen') || '',
                }));
              return {
                surfaceW: Math.round(surface.getBoundingClientRect().width),
                surfaceH: Math.round(surface.getBoundingClientRect().height),
                minimapBottom: Math.round(minimap.getBoundingClientRect().bottom),
                dockTop: Math.round(dock.getBoundingClientRect().top),
                cards,
                offscreenAttention: minimap.getAttribute('data-offscreen-attention') || '0',
                offscreenRunning: minimap.getAttribute('data-offscreen-running') || '0',
                badgeText: badge ? badge.textContent.trim() : '',
              };
            })()`);

            expect(initialMetrics.surfaceW).toBe(180);
            expect(initialMetrics.surfaceH).toBe(116);
            expect(initialMetrics.minimapBottom).toBeLessThanOrEqual(initialMetrics.dockTop);
            // Pinned widget 'com.pulsehub.service-metrics' must be excluded
            expect(initialMetrics.cards.map((c) => c.id)).not.toContain(
              'com.pulsehub.service-metrics',
            );
            expect(initialMetrics.cards).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  id: 'com.pulsehub.pulse-radar',
                  kind: 'widget',
                  tone: 'neutral',
                }),
                expect.objectContaining({
                  id: 'com.pulsehub.artifact.pr-minimap-225',
                  kind: 'artifact',
                  tone: 'success',
                }),
                expect.objectContaining({
                  id: 'acp-offscreen-waiting',
                  kind: 'acp',
                  tone: 'warning',
                  offscreen: 'true',
                }),
                expect.objectContaining({
                  id: 'acp-offscreen-running',
                  kind: 'acp',
                  tone: 'accent',
                  offscreen: 'true',
                }),
              ]),
            );
            expect(initialMetrics.offscreenAttention).toBe('1');
            expect(initialMetrics.offscreenRunning).toBe('1');
            expect(initialMetrics.badgeText.length).toBeGreaterThan(0);

            await maybeCaptureScreenshot(page, 'issue-225-minimap-expanded-offscreen.png');

            // 2. Verify automatic shift away from open right-side AI Assistant Drawer
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return true;
            })()`);
            await page.waitFor(`Boolean(document.querySelector('.acp-drawer'))`, 5_000);
            await sleep(240);
            const drawerClearance = await page.evalJson<{
              minimapRight: number;
              drawerLeft: number;
              drawerOpenAttr: string;
            }>(`(() => {
              const minimap = document.querySelector('[data-testid="canvas-minimap"]');
              const drawer = document.querySelector('.acp-drawer');
              return {
                minimapRight: Math.round(minimap.getBoundingClientRect().right),
                drawerLeft: Math.round(drawer.getBoundingClientRect().left),
                drawerOpenAttr: minimap.getAttribute('data-drawer-open') || '',
              };
            })()`);
            expect(drawerClearance.drawerOpenAttr).toBe('true');
            expect(drawerClearance.minimapRight).toBeLessThan(drawerClearance.drawerLeft);

            // Close drawer before navigation tests
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return true;
            })()`);
            await sleep(240);

            // 3. Click on offscreen card region in minimap -> canvas jumps smoothly without canvas pan leak
            const beforeClick = await readStageTransform(page);
            const targetClickPoint = await page.evalJson<{ x: number; y: number }>(`(() => {
              const card = document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="acp-offscreen-running"]');
              const rect = card.getBoundingClientRect();
              return {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              };
            })()`);
            await dispatchMouseClick(page, targetClickPoint.x, targetClickPoint.y);
            await sleep(320);

            const afterClick = await readStageTransform(page);
            expect(afterClick.offsetX).toBeLessThan(beforeClick.offsetX - 200);
            expect(afterClick.offsetY).toBeLessThan(beforeClick.offsetY - 150);

            // 4. Drag viewport box inside minimap -> real-time pan + persisted on pointerup
            const viewportBoxCenter = await page.evalJson<{ x: number; y: number }>(`(() => {
              const vp = document.querySelector('[data-testid="canvas-minimap-viewport"]');
              const rect = vp.getBoundingClientRect();
              return {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              };
            })()`);
            await dispatchMouseDrag(
              page,
              viewportBoxCenter.x,
              viewportBoxCenter.y,
              viewportBoxCenter.x - 36,
              viewportBoxCenter.y - 24,
              6,
            );
            await sleep(140);

            const afterDrag = await readStageTransform(page);
            expect(afterDrag.offsetX).toBeGreaterThan(afterClick.offsetX + 120);
            expect(afterDrag.offsetY).toBeGreaterThan(afterClick.offsetY + 80);

            const persistedAfterDrag = await page.evalJson<{
              offsetX: number;
              offsetY: number;
            }>(`(() => {
              const raw = JSON.parse(localStorage.getItem('pulse-hub:preview:viewports-by-canvas') || '{}');
              return raw.default || { offsetX: 0, offsetY: 0 };
            })()`);
            expect(Math.abs(persistedAfterDrag.offsetX - afterDrag.offsetX)).toBeLessThan(2);
            expect(Math.abs(persistedAfterDrag.offsetY - afterDrag.offsetY)).toBeLessThan(2);

            // Reset back to origin so offscreen waiting card is offscreen again, then test offscreen jump badge
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zoom-reset-btn"]')?.click();
              return true;
            })()`);
            await sleep(320);

            // 5. Click offscreen status badge -> flies to and centers the offscreen waiting ACP card
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-minimap-offscreen-badge"]')?.click();
              return true;
            })()`);
            await sleep(360);

            const waitingCardVisible = await page.evalJson<{
              left: number;
              right: number;
              top: number;
              bottom: number;
              vw: number;
              vh: number;
            }>(`(() => {
              const card = document.querySelector('[data-session-id="acp-offscreen-waiting"]');
              const rect = card.getBoundingClientRect();
              return {
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                top: Math.round(rect.top),
                bottom: Math.round(rect.bottom),
                vw: window.innerWidth,
                vh: window.innerHeight,
              };
            })()`);
            expect(waitingCardVisible.left).toBeGreaterThanOrEqual(0);
            expect(waitingCardVisible.right).toBeLessThanOrEqual(waitingCardVisible.vw);
            expect(waitingCardVisible.top).toBeGreaterThanOrEqual(0);
            expect(waitingCardVisible.bottom).toBeLessThanOrEqual(waitingCardVisible.vh);

            await maybeCaptureScreenshot(page, 'issue-225-minimap-navigated.png');

            // 6. Collapse minimap, verify compact icon + offscreen dot, and verify persistence across reload
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-minimap-collapse-btn"]')?.click();
              return true;
            })()`);
            await sleep(120);

            const collapsedState = await page.evalJson<{
              collapsedAttr: string;
              storedCollapsed: string | null;
              hasDot: boolean;
            }>(`(() => {
              const minimap = document.querySelector('[data-testid="canvas-minimap"]');
              return {
                collapsedAttr: minimap?.getAttribute('data-collapsed') || '',
                storedCollapsed: localStorage.getItem('pulse-hub:minimap-collapsed'),
                hasDot: Boolean(document.querySelector('[data-testid="canvas-minimap-collapsed-dot"]')),
              };
            })()`);
            expect(collapsedState.collapsedAttr).toBe('true');
            expect(collapsedState.storedCollapsed).toBe('true');
            expect(collapsedState.hasDot).toBe(true);

            await maybeCaptureScreenshot(page, 'issue-225-minimap-collapsed.png');

            // Reload and verify collapsed preference persisted
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap-expand-btn"]'))`,
              12_000,
            );
            await sleep(200);

            // Expand back via collapsed icon button
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-minimap-expand-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap-surface"]'))`,
              5_000,
            );

            // 7. Toggle minimap visibility via Cmd+K Command Palette (hide -> show)
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', 'minimap');
            await sleep(120);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(160);

            const afterCmdHide = await page.evalJson<{ exists: boolean; stored: string | null }>(
              `(() => ({
                exists: Boolean(document.querySelector('[data-testid="canvas-minimap"]')),
                stored: localStorage.getItem('pulse-hub:minimap-visible'),
              }))()`,
            );
            expect(afterCmdHide.exists).toBe(false);
            expect(afterCmdHide.stored).toBe('false');

            // Toggle back on via Cmd+K
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', 'minimap');
            await sleep(120);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap-surface"]'))`,
              5_000,
            );

            // 8. Verify en-US locale renders cleanly without Chinese characters
            await seedMinimapWorkspace(page, 'en-US');
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="canvas-minimap-offscreen-badge"]'))`,
              12_000,
            );
            const enText = await page.evalJson<string>(`(() => {
              const el = document.querySelector('[data-testid="canvas-minimap"]');
              return el ? el.textContent.trim() : '';
            })()`);
            expect(enText).toContain('Minimap');
            expect(enText).toContain('Off-screen:');
            expect(enText).not.toMatch(/[\u4e00-\u9fff]/);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    60_000,
  );
});
