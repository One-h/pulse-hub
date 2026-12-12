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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_353_EVIDENCE !== '0';

async function maybeCaptureScreenshot(
  page: HeadlessPageSession,
  filename: string,
): Promise<void> {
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

async function seedZonesWorkspace(page: HeadlessPageSession): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: 'zh-CN',
    }));
    localStorage.setItem('pulse-hub:theme-id', 'obsidian');
    localStorage.setItem('pulse-hub:developer-mode', 'false');
    localStorage.setItem('pulse-hub:minimap-visible', 'true');
    localStorage.setItem('pulse-hub:minimap-collapsed', 'false');
    localStorage.setItem(
      'pulse-hub:preview:viewports-by-canvas',
      JSON.stringify({ default: { offsetX: 0, offsetY: 0, scale: 1 } }),
    );
    localStorage.setItem(
      'pulse-hub:preview:canvases',
      JSON.stringify([{ id: 'default', name: '默认画布', sortOrder: 0 }]),
    );

    const artifactPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.zone-demo',
        name: '技术方案简报',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 320, h: 180 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'zone-demo',
          version: 1,
          liveStatus: 'static',
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
    };
    localStorage.setItem('pulse-hub:preview:custom-widgets', JSON.stringify([artifactPkg]));
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.zone-demo': {
          title: '技术方案简报',
          markdown: '支持语义分区框选成区、整框带卡拖动与鸟瞰路标。',
        },
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.pulse-radar',
          x: 80,
          y: 120,
          w: 300,
          h: 170,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.zone-demo',
          x: 420,
          y: 120,
          w: 320,
          h: 170,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.service-metrics',
          x: 920,
          y: 120,
          w: 280,
          h: 170,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
      ],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const now = Date.now();
    const acpSessions = [
      {
        sessionId: 'acp-zone-demo',
        canvasId: 'default',
        title: 'Issue #353 助手',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        x: 240,
        y: 360,
        w: 360,
        h: 200,
        visible: true,
        zIndex: 4,
        pinned: false,
        status: 'idle',
        permissionMode: 'ask',
        timeline: [
          {
            id: 't1',
            seq: 1,
            kind: 'assistant',
            text: '分区框原型已就绪，可进行交互验收。',
            ts: now - 2000,
          },
        ],
        archivedAt: null,
        createdAt: now - 10000,
        updatedAt: now - 1000,
      },
    ];
    localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(acpSessions));
    return true;
  })()`);
}

async function dispatchMouseClick(
  page: HeadlessPageSession,
  x: number,
  y: number,
  clickCount = 1,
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
    clickCount,
  });
  await sleep(24);
  await page.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount,
  });
}

async function dispatchMouseDblClick(
  page: HeadlessPageSession,
  x: number,
  y: number,
): Promise<void> {
  await dispatchMouseClick(page, x, y, 1);
  await sleep(24);
  await dispatchMouseClick(page, x, y, 2);
}

async function dispatchMouseDrag(
  page: HeadlessPageSession,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  steps = 8,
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

async function readStageScale(page: HeadlessPageSession): Promise<number> {
  return page.evalJson(`(() => {
    const stage = document.querySelector('.hybrid-canvas-stage');
    if (!stage) return 1;
    const match = stage.style.transform.match(/scale\\(([-\\d.]+)\\)/);
    return match ? Number(match[1]) : 1;
  })()`);
}

describe('Tier 2 Browser E2E: Canvas Semantic Zones (Issue #353)', () => {
  browserIt(
    'supports marquee zone creation, rename, color switch, fast-path drag with cards, drag-out detachment, local arrange, collapse/expand, 25% overview landmark dive-in, minimap outlines, dark/light themes, and zone deletion keeping cards',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await seedZonesWorkspace(page);
            await page.reload();

            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')) &&
               Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.zone-demo"]')) &&
               Boolean(document.querySelector('[data-session-id="acp-zone-demo"]'))`,
              15_000,
            );

            // 1. Marquee select the 3 left/bottom cards (radar, artifact, acp) and create zone
            await page.evalJson(`(() => {
              document.querySelector('[data-canvas-marquee-toggle="true"]').click();
              return true;
            })()`);
            await dispatchMouseDrag(page, 60, 100, 760, 620, 10);

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="create-zone-from-selection-btn"]'))`,
              6_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="create-zone-from-selection-btn"]').click();
              return true;
            })()`);

            await page.waitFor(
              `document.querySelectorAll('[data-testid="canvas-zone-frame"]').length === 1`,
              6_000,
            );

            const initialBadge = await page.evalJson<string>(
              `document.querySelector('[data-testid="zone-card-count-badge"]').textContent`,
            );
            expect(initialBadge).toContain('3');

            const firstZoneId = await page.evalJson<string>(
              `document.querySelector('[data-testid="canvas-zone-frame"]').getAttribute('data-zone-id')`,
            );

            // Verify Add-Card popover -> "+ New Zone" creates a second empty zone, then delete it
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="add-card-create-zone-btn"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="add-card-create-zone-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelectorAll('[data-testid="canvas-zone-frame"]').length === 2`,
              5_000,
            );
            await page.evalJson(`(() => {
              const frames = Array.from(document.querySelectorAll('[data-testid="canvas-zone-frame"]'));
              const secondFrame = frames.find((f) => f.getAttribute('data-zone-id') !== ${JSON.stringify(firstZoneId)});
              secondFrame?.querySelector('[data-testid="zone-delete-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelectorAll('[data-testid="canvas-zone-frame"]').length === 1`,
              5_000,
            );

            // Exit marquee mode back to default mode
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-canvas-marquee-toggle="true"]');
              if (btn?.getAttribute('aria-pressed') === 'true') btn.click();
              return true;
            })()`);

            // 2. Double-click title to rename & switch color to teal
            const titleRect = await page.evalJson<{ x: number; y: number }>(`(() => {
              const r = document.querySelector('[data-testid="zone-title"]').getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            await dispatchMouseDblClick(page, titleRect.x, titleRect.y);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="zone-title-input"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              const input = document.querySelector('[data-testid="zone-title-input"]');
              const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
              proto.set.call(input, '核心研发区');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="zone-title"]')?.textContent === '核心研发区'`,
              5_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-color-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="zone-color-option-teal"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-color-option-teal"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-zone-color') === 'teal'`,
              5_000,
            );

            // Verify minimap displays semantic zone rect
            await page.waitFor(
              `document.querySelectorAll('[data-testid="canvas-minimap-zone"]').length === 1`,
              5_000,
            );

            await maybeCaptureScreenshot(page, 'issue-353-obsidian-normal.png');

            // 3. Drag zone header and verify zone + all 3 member cards move together while outside card stays put
            const beforeDrag = await page.evalJson<{
              zoneLeft: number;
              zoneTop: number;
              radarLeft: number;
              radarTop: number;
              acpLeft: number;
              outsideLeft: number;
              headerX: number;
              headerY: number;
            }>(`(() => {
              const zone = document.querySelector('[data-testid="canvas-zone-frame"]');
              const header = document.querySelector('[data-testid="canvas-zone-header"]');
              const hr = header.getBoundingClientRect();
              const radar = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]');
              const acp = document.querySelector('[data-session-id="acp-zone-demo"]');
              const outside = document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]');
              return {
                zoneLeft: parseFloat(zone.style.left),
                zoneTop: parseFloat(zone.style.top),
                radarLeft: parseFloat(radar.style.left),
                radarTop: parseFloat(radar.style.top),
                acpLeft: parseFloat(acp.style.left),
                outsideLeft: parseFloat(outside.style.left),
                headerX: hr.left + hr.width * 0.52,
                headerY: hr.top + hr.height / 2,
              };
            })()`);

            await dispatchMouseDrag(
              page,
              beforeDrag.headerX,
              beforeDrag.headerY,
              beforeDrag.headerX + 120,
              beforeDrag.headerY + 60,
              8,
            );

            await page.waitFor(
              `parseFloat(document.querySelector('[data-testid="canvas-zone-frame"]').style.left) !== ${beforeDrag.zoneLeft}`,
              5_000,
            );

            const afterDrag = await page.evalJson<{
              zoneLeft: number;
              zoneTop: number;
              radarLeft: number;
              radarTop: number;
              acpLeft: number;
              outsideLeft: number;
            }>(`(() => {
              const zone = document.querySelector('[data-testid="canvas-zone-frame"]');
              const radar = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]');
              const acp = document.querySelector('[data-session-id="acp-zone-demo"]');
              const outside = document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]');
              return {
                zoneLeft: parseFloat(zone.style.left),
                zoneTop: parseFloat(zone.style.top),
                radarLeft: parseFloat(radar.style.left),
                radarTop: parseFloat(radar.style.top),
                acpLeft: parseFloat(acp.style.left),
                outsideLeft: parseFloat(outside.style.left),
              };
            })()`);

            const deltaX = afterDrag.zoneLeft - beforeDrag.zoneLeft;
            const deltaY = afterDrag.zoneTop - beforeDrag.zoneTop;
            expect(deltaX).toBeGreaterThanOrEqual(100);
            expect(deltaY).toBeGreaterThanOrEqual(40);
            expect(afterDrag.radarLeft - beforeDrag.radarLeft).toBe(deltaX);
            expect(afterDrag.radarTop - beforeDrag.radarTop).toBe(deltaY);
            expect(afterDrag.acpLeft - beforeDrag.acpLeft).toBe(deltaX);
            expect(afterDrag.outsideLeft).toBe(beforeDrag.outsideLeft);

            // 4. Click empty space to clear multi-selection, then drag one card (pulse-radar) out of the zone (3 -> 2)
            await dispatchMouseClick(page, 1180, 500);
            await page.waitFor(
              `!document.querySelector('[data-testid="selection-status"]')`,
              3_000,
            );
            const radarBar = await page.evalJson<{ x: number; y: number }>(`(() => {
              const r = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"] .widget-drag-bar').getBoundingClientRect();
              return { x: r.left + 60, y: r.top + r.height / 2 };
            })()`);
            await dispatchMouseDrag(page, radarBar.x, radarBar.y, radarBar.x + 760, radarBar.y + 240, 10);

            await page.waitFor(
              `document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-member-count') === '2'`,
              6_000,
            );

            // 5. Local arrange cards inside zone; outside cards remain untouched
            const outsideBeforeArrange = await page.evalJson<{
              radarLeft: number;
              metricsLeft: number;
            }>(`(() => ({
              radarLeft: parseFloat(document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]').style.left),
              metricsLeft: parseFloat(document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]').style.left),
            }))()`);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-arrange-btn"]').click();
              return true;
            })()`);
            await sleep(80);

            const outsideAfterArrange = await page.evalJson<{
              radarLeft: number;
              metricsLeft: number;
              memberCount: string | null;
            }>(`(() => ({
              radarLeft: parseFloat(document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]').style.left),
              metricsLeft: parseFloat(document.querySelector('[data-widget-id="com.pulsehub.service-metrics"]').style.left),
              memberCount: document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-member-count') ?? null,
            }))()`);
            expect(outsideAfterArrange.radarLeft).toBe(outsideBeforeArrange.radarLeft);
            expect(outsideAfterArrange.metricsLeft).toBe(outsideBeforeArrange.metricsLeft);
            expect(outsideAfterArrange.memberCount).toBe('2');

            // 6. Collapse zone: cards are visually hidden (not unmounted) and expand restores visibility
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-collapse-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-collapsed') === 'true' &&
               document.querySelector('[data-session-id="acp-zone-demo"]')?.getAttribute('data-zone-collapsed') === 'true'`,
              5_000,
            );
            const collapsedVisibility = await page.evalJson<{
              acpVis: string;
              artifactVis: string;
              acpStillMounted: boolean;
              badgeText: string | null;
            }>(`(() => {
              const acp = document.querySelector('[data-session-id="acp-zone-demo"]');
              const art = document.querySelector('[data-widget-id="com.pulsehub.artifact.zone-demo"]');
              return {
                acpVis: acp ? getComputedStyle(acp).visibility : 'missing',
                artifactVis: art ? getComputedStyle(art).visibility : 'missing',
                acpStillMounted: Boolean(acp),
                badgeText: document.querySelector('[data-testid="zone-card-count-badge"]')?.textContent ?? null,
              };
            })()`);
            expect(collapsedVisibility.acpStillMounted).toBe(true);
            expect(collapsedVisibility.acpVis).toBe('hidden');
            expect(collapsedVisibility.artifactVis).toBe('hidden');
            expect(collapsedVisibility.badgeText).toContain('2');

            await maybeCaptureScreenshot(page, 'issue-353-collapsed.png');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-collapse-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-collapsed') === 'false' &&
               getComputedStyle(document.querySelector('[data-session-id="acp-zone-demo"]')).visibility === 'visible'`,
              5_000,
            );

            // 7. Zoom to ~25% overview LOD -> verify inverse-scaled zone landmark & double-click dive-in
            for (let i = 0; i < 11; i++) {
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="canvas-zoom-out-btn"]').click();
                return true;
              })()`);
              await sleep(25);
            }
            await page.waitFor(
              `document.querySelector('.hybrid-canvas-root')?.getAttribute('data-zoom-lod') === 'overview'`,
              6_000,
            );

            const overviewInfo = await page.evalJson<{
              scale: number;
              zoneLod: string | null;
              titleFontPx: number;
              minimapZoneColor: string | null;
            }>(`(() => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const match = stage?.style.transform.match(/scale\\(([-\\d.]+)\\)/);
              const titleEl = document.querySelector('[data-testid="zone-title"]');
              const minimapZone = document.querySelector('[data-testid="canvas-minimap-zone"]');
              return {
                scale: match ? Number(match[1]) : 1,
                zoneLod: document.querySelector('[data-testid="canvas-zone-frame"]')?.getAttribute('data-zoom-lod') ?? null,
                titleFontPx: titleEl ? parseFloat(getComputedStyle(titleEl).fontSize) : 0,
                minimapZoneColor: minimapZone?.getAttribute('data-zone-color') ?? null,
              };
            })()`);
            expect(overviewInfo.scale).toBeLessThanOrEqual(0.28);
            expect(overviewInfo.zoneLod).toBe('overview');
            expect(overviewInfo.titleFontPx).toBeGreaterThanOrEqual(28);
            expect(overviewInfo.minimapZoneColor).toBe('teal');

            await maybeCaptureScreenshot(page, 'issue-353-overview-25pct.png');

            // Double-click zone header in overview mode -> dive smoothly back in
            const overviewHeader = await page.evalJson<{ x: number; y: number }>(`(() => {
              const hr = document.querySelector('[data-testid="canvas-zone-header"]').getBoundingClientRect();
              return { x: hr.left + hr.width / 2, y: hr.top + hr.height / 2 };
            })()`);
            await dispatchMouseDblClick(page, overviewHeader.x, overviewHeader.y);

            await page.waitFor(
              `(() => {
                const stage = document.querySelector('.hybrid-canvas-stage');
                const match = stage?.style.transform.match(/scale\\(([-\\d.]+)\\)/);
                return match ? Number(match[1]) > 0.55 : false;
              })()`,
              6_000,
            );
            const divedScale = await readStageScale(page);
            expect(divedScale).toBeGreaterThan(0.55);

            // 8. Verify Paper light theme readability via Settings UI and idle 0 FPS
            await page.evalJson(`(() => {
              const btns = Array.from(document.querySelectorAll('.hud-dock button'));
              const settingsBtn = btns.find((b) => b.textContent?.includes('设置') || b.textContent?.includes('Settings'));
              settingsBtn?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('.theme-grid'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              const opts = Array.from(document.querySelectorAll('.theme-option'));
              const paperOpt = opts.find((o) => o.textContent?.includes('Paper'));
              paperOpt?.click();
              const closeBtn = document.querySelector('.settings-modal .icon-btn, .modal-card .icon-btn');
              closeBtn?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.documentElement.getAttribute('data-theme') === 'paper' && !document.querySelector('.theme-grid')`,
              5_000,
            );
            await sleep(220);
            const idleAnimCount = await page.evalJson<number>(`(() => {
              const frame = document.querySelector('[data-testid="canvas-zone-frame"]');
              return frame ? frame.getAnimations({ subtree: true }).length : -1;
            })()`);
            expect(idleAnimCount).toBe(0);
            await maybeCaptureScreenshot(page, 'issue-353-paper-light.png');

            // Restore dark theme, delete zone, and verify all cards remain preserved
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="zone-delete-btn"]').click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelectorAll('[data-testid="canvas-zone-frame"]').length === 0`,
              5_000,
            );
            const preservedCards = await page.evalJson<number>(`(() => {
              return (
                document.querySelectorAll('.widget-frame').length
              );
            })()`);
            expect(preservedCards).toBe(4);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    60_000,
  );
});
