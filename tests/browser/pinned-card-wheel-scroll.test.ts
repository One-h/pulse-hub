import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

async function captureEvidenceIfEnabled(
  page: HeadlessPageSession,
  filename: string,
): Promise<void> {
  if (process.env.CAPTURE_ISSUE_463_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const result = await page.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(result.data, 'base64'));
}

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const PINNED_MD_WIDGET_ID = 'com.pulsehub.artifact.pinned-wheel-report';
const STAGE_MD_WIDGET_ID = 'com.pulsehub.artifact.stage-wheel-report';
const STAGE_ACP_SESSION_ID = 'acp-stage-wheel-463';

interface ParsedTransform {
  x: number;
  y: number;
  scale: number;
}

function parseTransform(transformStr: string): ParsedTransform {
  const translateMatch = transformStr.match(/translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)/);
  const scaleMatch = transformStr.match(/scale\(([^)]+)\)/);
  return {
    x: translateMatch ? Number(translateMatch[1]) : 0,
    y: translateMatch ? Number(translateMatch[2]) : 0,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  };
}

function buildFixture() {
  const pinnedMarkdown = [
    '# Release Review Report',
    '',
    'Pinned at 1:1 viewport scale while the background canvas is zoomed out below 75%.',
    '',
    ...Array.from(
      { length: 34 },
      (_, idx) =>
        `- Item ${String(idx + 1).padStart(2, '0')}: Independent card scroll check across canvas zoom levels and trackpad inertia rounds.`,
    ),
  ].join('\n');

  const stageMarkdown = [
    '# Background Canvas Card',
    '',
    ...Array.from(
      { length: 24 },
      (_, idx) => `- Note ${idx + 1}: Non-pinned cards keep wheel pass-through below 75% zoom.`,
    ),
  ].join('\n');

  const pinnedPackage = {
    manifest: {
      schemaVersion: '1.0',
      id: PINNED_MD_WIDGET_ID,
      name: 'Release Review Report',
      version: '1.0.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 400, h: 360 },
      topics: [],
      sources: [],
      permissions: { network: [] },
      configSchema: {},
      actions: [],
      artifact: {
        kind: 'markdown',
        artifactId: 'pinned-wheel-report',
        version: 1,
      },
    },
    logicJs: null,
    viewJs: null,
    viewHtml: null,
  };

  const stagePackage = {
    manifest: {
      schemaVersion: '1.0',
      id: STAGE_MD_WIDGET_ID,
      name: 'Background Notes',
      version: '1.0.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 360, h: 280 },
      topics: [],
      sources: [],
      permissions: { network: [] },
      configSchema: {},
      actions: [],
      artifact: {
        kind: 'markdown',
        artifactId: 'stage-wheel-report',
        version: 1,
      },
    },
    logicJs: null,
    viewJs: null,
    viewHtml: null,
  };

  const timeline = Array.from({ length: 18 }, (_, idx) => ({
    id: `turn-${idx + 1}`,
    kind: idx % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${idx + 1}: background ACP session remains scrollable only at >= 75% zoom.`,
    ts: 1765000000000 + idx * 1000,
  }));

  return {
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    sessions: [
      {
        sessionId: STAGE_ACP_SESSION_ID,
        canvasId: 'default',
        title: 'Background Agent',
        engine: 'claude',
        cwd: '/tmp/pulse-hub',
        x: 780,
        y: 360,
        w: 380,
        h: 320,
        visible: true,
        zIndex: 1,
        pinned: false,
        status: 'idle',
        timeline,
        createdAt: 1765000000000,
        updatedAt: 1765000018000,
      },
    ],
    packages: [pinnedPackage, stagePackage],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId: PINNED_MD_WIDGET_ID,
          x: 68,
          y: 112,
          w: 400,
          h: 360,
          visible: true,
          zIndex: 3,
          pinned: true,
        },
        {
          canvasId: 'default',
          widgetId: STAGE_MD_WIDGET_ID,
          x: 760,
          y: 60,
          w: 360,
          h: 260,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [PINNED_MD_WIDGET_ID]: {
        title: 'Release Review Report',
        blocks: [{ type: 'markdown', content: pinnedMarkdown }],
      },
      [STAGE_MD_WIDGET_ID]: {
        title: 'Background Notes',
        blocks: [{ type: 'markdown', content: stageMarkdown }],
      },
    },
  };
}

describe('L2: Pinned Card Wheel Scrolling Below 75% Canvas Zoom (Issue #463)', () => {
  browserIt(
    'scrolls a pinned card internally at ~45% canvas zoom without panning the canvas, while unpinned cards still pass wheel through',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 300 });
            const fixture = buildFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.sessions))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.packages))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 500 });

            const ready = await page.waitFor<boolean>(`(() => {
              const pinnedFrame = document.querySelector('.pinned-cards-layer .widget-frame[data-widget-id="${PINNED_MD_WIDGET_ID}"][data-pinned="true"]');
              const pinnedBody = pinnedFrame?.querySelector('.schema-card-body');
              const stageCard = document.querySelector('.hybrid-canvas-stage .widget-frame[data-widget-id="${STAGE_MD_WIDGET_ID}"][data-pinned="false"]');
              const stageAcp = document.querySelector('.hybrid-canvas-stage .widget-frame[data-session-id="${STAGE_ACP_SESSION_ID}"][data-pinned="false"]');
              return Boolean(
                pinnedBody &&
                  pinnedBody.scrollHeight > pinnedBody.clientHeight + 80 &&
                  stageCard &&
                  stageAcp,
              );
            })()`, 10_000);
            expect(ready).toBe(true);

            const getCanvasTransform = async (): Promise<ParsedTransform> => {
              const raw = await page.evalJson<string>(
                `document.querySelector('.hybrid-canvas-stage')?.style.transform ?? ''`,
              );
              return parseTransform(raw);
            };

            const zoomOutToTarget = async (targetScale: number) => {
              for (let i = 0; i < 40; i += 1) {
                const current = await getCanvasTransform();
                if (current.scale <= targetScale + 0.015) break;
                const stepDelta = current.scale - targetScale > 0.12 ? 32 : 12;
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mouseWheel',
                  x: 620,
                  y: 400,
                  modifiers: 2,
                  deltaX: 0,
                  deltaY: stepDelta,
                });
                await sleep(25);
              }
              await sleep(320);
            };

            // Zoom canvas down to ~45% (< 75% pass-through threshold)
            await zoomOutToTarget(0.45);
            const zoomedOut45 = await getCanvasTransform();
            expect(zoomedOut45.scale).toBeGreaterThanOrEqual(0.4);
            expect(zoomedOut45.scale).toBeLessThanOrEqual(0.5);

            // Reset pinned scrollTop to 0 and get its center point
            const pinnedPoint = await page.evalJson<{ x: number; y: number; scrollTop: number }>(
              `(() => {
                const body = document.querySelector('.pinned-cards-layer [data-widget-id="${PINNED_MD_WIDGET_ID}"] .schema-card-body');
                body.scrollTop = 0;
                const r = body.getBoundingClientRect();
                return {
                  x: Math.round(r.left + r.width / 2),
                  y: Math.round(r.top + r.height / 2),
                  scrollTop: body.scrollTop,
                };
              })()`,
            );
            expect(pinnedPoint.scrollTop).toBe(0);

            // Dispatch real wheel events inside the pinned card at 45% canvas zoom
            const beforePinnedWheel = await getCanvasTransform();
            for (let i = 0; i < 3; i += 1) {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: pinnedPoint.x,
                y: pinnedPoint.y,
                deltaX: 0,
                deltaY: 110,
              });
              await sleep(40);
            }
            await sleep(140);

            const afterPinnedWheel = await getCanvasTransform();
            const pinnedScrollAfter = await page.evalJson<number>(
              `document.querySelector('.pinned-cards-layer [data-widget-id="${PINNED_MD_WIDGET_ID}"] .schema-card-body')?.scrollTop ?? -1`,
            );
            expect(pinnedScrollAfter).toBeGreaterThan(150);
            expect(afterPinnedWheel.x).toBeCloseTo(beforePinnedWheel.x, 1);
            expect(afterPinnedWheel.y).toBeCloseTo(beforePinnedWheel.y, 1);
            expect(afterPinnedWheel.scale).toBeCloseTo(beforePinnedWheel.scale, 3);

            await captureEvidenceIfEnabled(page, 'issue-463-pinned-wheel-scroll-45pct.png');

            // Wait past idle window (> 220ms), then wheel over the unpinned stage card at 45%
            await sleep(280);
            const stageCardPt = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const el = document.querySelector('.hybrid-canvas-stage .widget-frame[data-widget-id="${STAGE_MD_WIDGET_ID}"]');
                const r = el.getBoundingClientRect();
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              })()`,
            );
            const beforeStageWheel = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: stageCardPt.x,
              y: stageCardPt.y,
              deltaX: 40,
              deltaY: 90,
            });
            await sleep(80);

            const afterStageWheel = await getCanvasTransform();
            expect(afterStageWheel.x).toBeCloseTo(beforeStageWheel.x - 40, 1);
            expect(afterStageWheel.y).toBeCloseTo(beforeStageWheel.y - 90, 1);

            // Also confirm at ~65% (< 75% pass-through, >= 55% detail LOD where .acp-timeline-scroll is mounted)
            // that an unpinned scrollable card still passes wheel straight through to the canvas
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await sleep(280);
            await zoomOutToTarget(0.66);
            const zoomedOut66 = await getCanvasTransform();
            expect(zoomedOut66.scale).toBeGreaterThanOrEqual(0.58);
            expect(zoomedOut66.scale).toBeLessThan(0.75);

            const acpPt = await page.evalJson<{ x: number; y: number; scrollable: boolean }>(
              `(() => {
                const el = document.querySelector('.hybrid-canvas-stage [data-session-id="${STAGE_ACP_SESSION_ID}"] .acp-timeline-scroll');
                if (!el) return { x: 0, y: 0, scrollable: false };
                el.scrollTop = 0;
                const r = el.getBoundingClientRect();
                return {
                  x: Math.round(r.left + r.width / 2),
                  y: Math.round(r.top + r.height / 2),
                  scrollable: el.scrollHeight > el.clientHeight + 20,
                };
              })()`,
            );
            expect(acpPt.scrollable).toBe(true);

            const beforeAcpPassThrough = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: acpPt.x,
              y: acpPt.y,
              deltaX: 30,
              deltaY: 85,
            });
            await sleep(80);

            const afterAcpPassThrough = await getCanvasTransform();
            const acpScrollAfter = await page.evalJson<number>(
              `document.querySelector('.hybrid-canvas-stage [data-session-id="${STAGE_ACP_SESSION_ID}"] .acp-timeline-scroll')?.scrollTop ?? -1`,
            );
            expect(acpScrollAfter).toBe(0);
            expect(afterAcpPassThrough.x).toBeCloseTo(beforeAcpPassThrough.x - 30, 1);
            expect(afterAcpPassThrough.y).toBeCloseTo(beforeAcpPassThrough.y - 85, 1);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
