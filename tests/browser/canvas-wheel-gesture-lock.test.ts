import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer, type HeadlessPageSession } from '../helpers/headlessChrome';

async function captureEvidenceIfEnabled(page: HeadlessPageSession, filename: string): Promise<void> {
  if (process.env.CAPTURE_ISSUE_309_EVIDENCE !== '1') return;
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

const ACP_SESSION_ID = 'acp-wheel-lock-demo';
const MD_WIDGET_ID = 'com.pulsehub.artifact.md-wheel-lock-demo';
const GRAPH_WIDGET_ID = 'com.pulsehub.artifact.graph-wheel-lock-demo';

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

function buildMultiCardWheelFixture() {
  const longMarkdown = [
    '# Wheel Gesture Arbitration Report',
    '',
    ...Array.from(
      { length: 28 },
      (_, idx) => `- Section ${idx + 1}: Verifying boundary release and continuous inertia locking on multi-card canvas.`,
    ),
  ].join('\n');

  const timeline = Array.from({ length: 18 }, (_, idx) => ({
    id: `turn-${idx + 1}`,
    kind: idx % 2 === 0 ? 'user' : 'assistant',
    text: `Timeline turn ${idx + 1}: checking scroll containment and wheel ownership across canvas cards.`,
    ts: 1765000000000 + idx * 1000,
  }));

  const mdPackage = {
    manifest: {
      schemaVersion: '1.0',
      id: MD_WIDGET_ID,
      name: 'Scrollable Report',
      version: '1.0.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 320, h: 220 },
      topics: [],
      sources: [],
      permissions: { network: [] },
      configSchema: {},
      actions: [],
      artifact: {
        kind: 'markdown',
        artifactId: 'md-wheel-lock-demo',
        version: 1,
      },
    },
    logicJs: null,
    viewJs: null,
    viewHtml: null,
  };

  const graphOps = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1765000001000,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-1', title: 'Flow', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1765000002000,
      actor: 'Agent',
      op: {
        op: 'add_node',
        id: 'n-root',
        title: 'Start Gesture',
        summary: 'Root graph node for wheel isolation verification.',
        status: 'verified',
        groupId: 'g-1',
      },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1765000003000,
      actor: 'Agent',
      op: {
        op: 'add_node',
        id: 'n-next',
        title: 'Active Graph Pan',
        summary: 'Activated graph captures internal wheel & pinch.',
        status: 'active',
        groupId: 'g-1',
      },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1765000004000,
      actor: 'Agent',
      op: { op: 'add_edge', from: 'n-root', to: 'n-next', kind: 'leads_to', label: 'next' },
    },
  ];

  const graphPackage = {
    manifest: {
      schemaVersion: '1.0',
      id: GRAPH_WIDGET_ID,
      name: 'Wheel Graph Demo',
      version: '1.0.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 460, h: 280 },
      topics: [],
      sources: [],
      permissions: { network: [] },
      configSchema: {},
      actions: [],
      artifact: {
        kind: 'graph',
        artifactId: 'graph-wheel-lock-demo',
        version: 1,
      },
    },
    logicJs: null,
    viewJs: null,
    viewHtml: null,
  };

  return {
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    sessions: [
      {
        sessionId: ACP_SESSION_ID,
        canvasId: 'default',
        title: 'Scrollable Agent',
        engine: 'claude',
        cwd: '/tmp/pulse-hub',
        x: 200,
        y: 80,
        w: 360,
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
    packages: [mdPackage, graphPackage],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId: MD_WIDGET_ID,
          x: 620,
          y: 80,
          w: 320,
          h: 220,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: GRAPH_WIDGET_ID,
          x: 620,
          y: 380,
          w: 460,
          h: 280,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
      ],
    },
    states: {
      [MD_WIDGET_ID]: {
        title: 'Scrollable Report',
        blocks: [{ type: 'markdown', content: longMarkdown }],
      },
      [GRAPH_WIDGET_ID]: {
        title: 'Wheel Graph Demo',
        graph: {
          artifactId: 'graph-wheel-lock-demo',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'Main', createdAt: 1765000000000 }],
          opsByBranch: { main: graphOps },
        },
      },
    },
  };
}

describe('L2: Multi-Card Canvas Wheel Gesture Lock, Boundary Release, Zoom Pass-Through & Graph Activation (Issue #309)', () => {
  browserIt(
    'locks canvas ownership during inertia, releases boundaries in two stages, passes wheel through below 0.75x, and gates small Living Graph wheel on click selection',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 300 });
            const fixture = buildMultiCardWheelFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.sessions))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.packages))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 400 });

            const ready = await page.waitFor<boolean>(`(() => {
              const acp = document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll');
              const md = document.querySelector('[data-widget-id="${MD_WIDGET_ID}"] .schema-card-body');
              const graph = document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="artifact-graph-card"]');
              return Boolean(acp && acp.scrollHeight > acp.clientHeight + 20 && md && md.scrollHeight > md.clientHeight + 20 && graph);
            })()`, 10_000);
            expect(ready).toBe(true);

            const getCanvasTransform = async (): Promise<ParsedTransform> => {
              const raw = await page.evalJson<string>(
                `document.querySelector('.hybrid-canvas-stage')?.style.transform ?? ''`,
              );
              return parseTransform(raw);
            };

            const getGraphState = async () => {
              const raw = await page.evalJson<{
                autoFit: string | null;
                selected: string | null;
                wheelActive: string | null;
                activePillVisible: boolean;
                transform: string;
              }>(`(() => {
                const card = document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="artifact-graph-card"]');
                const layer = card?.querySelector('[data-testid="graph-viewport-layer"]');
                return {
                  autoFit: card?.getAttribute('data-graph-auto-fit') ?? null,
                  selected: card?.getAttribute('data-graph-selected') ?? null,
                  wheelActive: card?.getAttribute('data-graph-wheel-active') ?? null,
                  activePillVisible: Boolean(card?.querySelector('[data-testid="graph-wheel-active-pill"]')),
                  transform: layer ? layer.style.transform : '',
                };
              })()`);
              return { ...raw, parsed: parseTransform(raw.transform) };
            };

            const clickAt = async (x: number, y: number) => {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x,
                y,
                button: 'left',
                buttons: 1,
                clickCount: 1,
              });
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x,
                y,
                button: 'left',
                buttons: 0,
                clickCount: 1,
              });
              await sleep(60);
            };

            // Reset ACP timeline scrollTop to 0 so vertical scrolling has room if hijacked
            await page.evalJson(`(() => {
              const acp = document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll');
              if (acp) acp.scrollTop = 0;
              return true;
            })()`);

            // =========================================================================
            // Scenario A: Empty-canvas wheel stream locks to 'canvas' and is NOT
            // hijacked when gliding over ACP card or active Living Graph card (<220ms)
            // =========================================================================
            const acpRect = await page.evalJson<{ left: number; top: number; height: number }>(
              `(() => {
                const r = document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll').getBoundingClientRect();
                return { left: r.left, top: r.top, height: r.height };
              })()`,
            );
            const startEmptyX = Math.round(acpRect.left - 45);
            const startEmptyY = Math.round(acpRect.top + acpRect.height * 0.5);

            const beforeA = await getCanvasTransform();
            // Step A1: Start panning canvas left so ACP card slides under cursor (startEmptyX, startEmptyY)
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: startEmptyX,
              y: startEmptyY,
              deltaX: 120,
              deltaY: 0,
            });
            await sleep(40);

            const hitUnderCursor = await page.evalJson<boolean>(
              `Boolean(document.elementFromPoint(${startEmptyX}, ${startEmptyY})?.closest('.acp-timeline-scroll'))`,
            );
            expect(hitUnderCursor).toBe(true);

            // Step A2: Continue wheeling within < 220ms inertia window right over ACP timeline
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: startEmptyX,
              y: startEmptyY,
              deltaX: 30,
              deltaY: 90,
            });
            await sleep(50);

            const afterAcpGlide = await getCanvasTransform();
            const acpScrollTopAfterGlide = await page.evalJson<number>(
              `document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll')?.scrollTop ?? -1`,
            );
            expect(afterAcpGlide.x).toBeCloseTo(beforeA.x - 150, 1);
            expect(afterAcpGlide.y).toBeCloseTo(beforeA.y - 90, 1);
            expect(acpScrollTopAfterGlide).toBe(0);

            // Reset viewport and verify gliding from empty space over an ACTIVATED Living Graph card
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await sleep(280);

            // Click graph stage blank bottom-center to activate it without hitting zoom controls or nodes
            const graphStageRect = await page.evalJson<{
              left: number;
              top: number;
              width: number;
              height: number;
            }>(`(() => {
              const r = document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="graph-stage"]').getBoundingClientRect();
              return { left: r.left, top: r.top, width: r.width, height: r.height };
            })()`);
            await clickAt(
              Math.round(graphStageRect.left + graphStageRect.width * 0.5),
              Math.round(graphStageRect.top + graphStageRect.height - 16),
            );
            const activatedForGlide = await getGraphState();
            expect(activatedForGlide.wheelActive).toBe('true');
            expect(activatedForGlide.autoFit).toBe('true');

            await sleep(260);
            const beforeGraphGlide = await getCanvasTransform();
            const graphBeforeGlide = await getGraphState();
            const graphStartX = Math.round(graphStageRect.left - 45);
            const graphStartY = Math.round(graphStageRect.top + graphStageRect.height * 0.5);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: graphStartX,
              y: graphStartY,
              deltaX: 120,
              deltaY: 0,
            });
            await sleep(40);
            const overActiveGraph = await page.evalJson<boolean>(
              `Boolean(document.elementFromPoint(${graphStartX}, ${graphStartY})?.closest('[data-testid="graph-stage"]'))`,
            );
            expect(overActiveGraph).toBe(true);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: graphStartX,
              y: graphStartY,
              deltaX: 40,
              deltaY: 60,
            });
            await sleep(50);

            const afterGraphGlide = await getCanvasTransform();
            const graphAfterGlide = await getGraphState();
            expect(afterGraphGlide.x).toBeCloseTo(beforeGraphGlide.x - 160, 1);
            expect(afterGraphGlide.y).toBeCloseTo(beforeGraphGlide.y - 60, 1);
            expect(graphAfterGlide.autoFit).toBe('true');
            expect(graphAfterGlide.parsed.x).toBeCloseTo(graphBeforeGlide.parsed.x, 1);
            expect(graphAfterGlide.parsed.y).toBeCloseTo(graphBeforeGlide.parsed.y, 1);

            // =========================================================================
            // Scenario B: Two-stage boundary release on MD card & horizontal swipe release
            // =========================================================================
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await page.evalJson(`(() => {
              const md = document.querySelector('[data-widget-id="${MD_WIDGET_ID}"] .schema-card-body');
              if (md) md.scrollTop = Math.max(0, md.scrollHeight - md.clientHeight - 25);
              return true;
            })()`);
            await sleep(280);

            const mdPt = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const r = document.querySelector('[data-widget-id="${MD_WIDGET_ID}"] .schema-card-body').getBoundingClientRect();
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              })()`,
            );

            const beforeBoundaryCanvas = await getCanvasTransform();
            // Tick 1: reaches bottom (still has 25px room -> locks 'card')
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: mdPt.x,
              y: mdPt.y,
              deltaX: 0,
              deltaY: 60,
            });
            await sleep(40);
            // Tick 2 (< 220ms): inertia tail after hitting bottom MUST be swallowed by card
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: mdPt.x,
              y: mdPt.y,
              deltaX: 0,
              deltaY: 80,
            });
            await sleep(50);

            const afterBoundaryInertia = await getCanvasTransform();
            expect(afterBoundaryInertia.y).toBeCloseTo(beforeBoundaryCanvas.y, 1);

            // Pause > 220ms at bottom -> new round releases to main canvas!
            await sleep(260);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: mdPt.x,
              y: mdPt.y,
              deltaX: 0,
              deltaY: 75,
            });
            await sleep(50);
            const afterBoundaryRelease = await getCanvasTransform();
            expect(afterBoundaryRelease.y).toBeCloseTo(beforeBoundaryCanvas.y - 75, 1);

            // Scroll MD card back to middle, pause > 220ms, then swipe horizontally -> pans canvas!
            await page.evalJson(`(() => {
              const md = document.querySelector('[data-widget-id="${MD_WIDGET_ID}"] .schema-card-body');
              if (md) md.scrollTop = 60;
              return true;
            })()`);
            await sleep(260);
            const beforeHoriz = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: mdPt.x,
              y: mdPt.y,
              deltaX: 70,
              deltaY: 3, // realistic trackpad horizontal swipe with small vertical jitter
            });
            await sleep(50);
            const afterHoriz = await getCanvasTransform();
            const mdScrollAfterHoriz = await page.evalJson<number>(
              `document.querySelector('[data-widget-id="${MD_WIDGET_ID}"] .schema-card-body')?.scrollTop ?? -1`,
            );
            expect(afterHoriz.x).toBeCloseTo(beforeHoriz.x - 70, 1);
            expect(mdScrollAfterHoriz).toBe(60);

            // =========================================================================
            // Scenario C: Zoom-Out Pass-Through (scale < 0.75) skips card capture
            // =========================================================================
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await page.evalJson(`(() => {
              const acp = document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll');
              if (acp) acp.scrollTop = 0;
              return true;
            })()`);
            await sleep(260);

            // Zoom out via Ctrl+wheel to ~0.66x (< 0.75 pass-through threshold, >= 0.55 detail LOD)
            for (let i = 0; i < 2; i += 1) {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: 640,
                y: 400,
                modifiers: 2,
                deltaX: 0,
                deltaY: 32,
              });
              await sleep(25);
            }
            await sleep(260);
            const zoomedOutCanvas = await getCanvasTransform();
            expect(zoomedOutCanvas.scale).toBeLessThan(0.75);

            // Even with Living Graph card selected, at scale < 0.75 it yields pass-through!
            const graphAtLowZoom = await getGraphState();
            expect(graphAtLowZoom.wheelActive).toBe('false');
            await captureEvidenceIfEnabled(page, 'issue-309-zoom-passthrough.png');

            const acpPtZoomedOut = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const r = document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll').getBoundingClientRect();
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              })()`,
            );
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: acpPtZoomedOut.x,
              y: acpPtZoomedOut.y,
              deltaX: 40,
              deltaY: 85,
            });
            await sleep(50);

            const afterZoomedOutPan = await getCanvasTransform();
            const acpScrollAtLowZoom = await page.evalJson<number>(
              `document.querySelector('[data-session-id="${ACP_SESSION_ID}"] .acp-timeline-scroll')?.scrollTop ?? -1`,
            );
            expect(afterZoomedOutPan.x).toBeCloseTo(zoomedOutCanvas.x - 40, 1);
            expect(afterZoomedOutPan.y).toBeCloseTo(zoomedOutCanvas.y - 85, 1);
            expect(acpScrollAtLowZoom).toBe(0);

            // =========================================================================
            // Scenario D: Living Graph small card requires click activation; Esc / empty
            // canvas click restores pass-through; Focus mode stays unconditionally active
            // =========================================================================
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await sleep(260);

            // Clear selection with Esc
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await sleep(80);

            const graphUnselected = await getGraphState();
            expect(graphUnselected.selected).toBe('false');
            expect(graphUnselected.wheelActive).toBe('false');
            expect(graphUnselected.activePillVisible).toBe(false);
            await captureEvidenceIfEnabled(page, 'issue-309-graph-unselected.png');

            const graphStagePt = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const r = document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="graph-stage"]').getBoundingClientRect();
                return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height - 16) };
              })()`,
            );

            // Unselected graph card passes wheel straight through to main canvas
            const beforeUnselectedGraphWheel = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: graphStagePt.x,
              y: graphStagePt.y,
              deltaX: 50,
              deltaY: 40,
            });
            await sleep(60);
            const afterUnselectedGraphWheel = await getCanvasTransform();
            const graphStillAutoFit = await getGraphState();
            expect(afterUnselectedGraphWheel.x).toBeCloseTo(beforeUnselectedGraphWheel.x - 50, 1);
            expect(afterUnselectedGraphWheel.y).toBeCloseTo(beforeUnselectedGraphWheel.y - 40, 1);
            expect(graphStillAutoFit.autoFit).toBe('true');

            // Reset canvas, click graph stage to activate, then wheel pans graph internally
            await page.evalJson(`document.querySelector('.zoom-readout-btn')?.click()`);
            await sleep(120);
            const activeStagePt = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const r = document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="graph-stage"]').getBoundingClientRect();
                return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height - 16) };
              })()`,
            );
            await clickAt(activeStagePt.x, activeStagePt.y);

            const graphActivated = await getGraphState();
            expect(graphActivated.selected).toBe('true');
            expect(graphActivated.wheelActive).toBe('true');
            expect(graphActivated.activePillVisible).toBe(true);
            await captureEvidenceIfEnabled(page, 'issue-309-graph-activated.png');

            await sleep(260);
            const outerBeforeGraphPan = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: activeStagePt.x,
              y: activeStagePt.y,
              deltaX: 45,
              deltaY: 35,
            });
            await sleep(60);
            const outerAfterGraphPan = await getCanvasTransform();
            const graphAfterPan = await getGraphState();
            expect(outerAfterGraphPan.x).toBeCloseTo(outerBeforeGraphPan.x, 1);
            expect(outerAfterGraphPan.y).toBeCloseTo(outerBeforeGraphPan.y, 1);
            expect(graphAfterPan.autoFit).toBe('false');
            expect(graphAfterPan.parsed.x).toBeCloseTo(graphActivated.parsed.x - 45, 1);
            expect(graphAfterPan.parsed.y).toBeCloseTo(graphActivated.parsed.y - 35, 1);

            // Clicking empty canvas background clears selection & restores pass-through
            await clickAt(80, 120);
            const graphAfterEmptyClick = await getGraphState();
            expect(graphAfterEmptyClick.selected).toBe('false');
            expect(graphAfterEmptyClick.wheelActive).toBe('false');
            expect(graphAfterEmptyClick.activePillVisible).toBe(false);

            await sleep(260);
            const outerBeforePassBack = await getCanvasTransform();
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: activeStagePt.x,
              y: activeStagePt.y,
              deltaX: 35,
              deltaY: 25,
            });
            await sleep(60);
            const outerAfterPassBack = await getCanvasTransform();
            expect(outerAfterPassBack.x).toBeCloseTo(outerBeforePassBack.x - 35, 1);
            expect(outerAfterPassBack.y).toBeCloseTo(outerBeforePassBack.y - 25, 1);

            // Focus mode remains unconditionally wheel-active
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${GRAPH_WIDGET_ID}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            const focusSel = '[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]';
            await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(focusSel)}))`, 10_000);
            await sleep(120);
            const focusWheelActive = await page.evalJson<string | null>(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-wheel-active') ?? null`,
            );
            expect(focusWheelActive).toBe('true');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
