import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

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

function buildGraphGestureFixture() {
  const widgetId = 'com.pulsehub.artifact.graph-wheel-pinch-demo';
  const longEvidenceLines = Array.from(
    { length: 18 },
    (_, i) => `Metric #${i + 1}: p99 checkout latency=${3800 + i * 25}ms, pool_wait=${40 + i}ms`,
  ).join('\n');

  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      actor: 'Antigravity',
      note: 'Establish stages',
      op: { op: 'upsert_group', id: 'g-intake', title: 'Intake', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-analysis', title: 'Analysis', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-ship', title: 'Resolution', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      actor: 'Antigravity',
      note: 'Detected latency regression',
      op: {
        op: 'add_node',
        id: 'n-alert',
        title: 'API Gateway Latency Spike',
        summary: 'Elevated p99 tail latency across checkout cluster with detailed diagnostic trace.',
        status: 'blocked',
        groupId: 'g-intake',
        evidence: longEvidenceLines,
        fileRef: 'services/gateway/router.ts:142',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      actor: 'Antigravity',
      note: 'Captured thread dump #1',
      op: {
        op: 'update_node',
        id: 'n-alert',
        reason: 'Initial queue depth exceeded threshold on shard-02 and shard-04',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      actor: 'Antigravity',
      note: 'Captured thread dump #2',
      op: {
        op: 'update_node',
        id: 'n-alert',
        reason: 'Confirmed connection wait queue growing linearly under burst traffic',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      actor: 'Antigravity',
      note: 'Captured thread dump #3',
      op: {
        op: 'update_node',
        id: 'n-alert',
        reason: 'Correlated pool exhaustion with upstream retry storm',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-pool',
        title: 'DB Pool Saturation',
        summary: '32/32 connections pinned by slow range scan queries',
        status: 'verified',
        groupId: 'g-analysis',
        fileRef: 'services/checkout/pool.ts:58',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-cache',
        title: 'Redis Eviction Check',
        summary: 'Verified hit rate stayed at 99.4% during incident window',
        status: 'rejected',
        groupId: 'g-analysis',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Expand Pool & Add Index',
        summary: 'Increased pool ceiling to 64 and added composite index',
        status: 'decided',
        groupId: 'g-ship',
        fileRef: 'migrations/2026_add_idx.sql:12',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      actor: 'Antigravity',
      op: { op: 'add_edge', from: 'n-alert', to: 'n-pool', kind: 'leads_to', label: 'root cause' },
    },
    {
      seq: 12,
      branchId: 'main',
      ts: 1700000012000,
      actor: 'Antigravity',
      op: { op: 'add_edge', from: 'n-alert', to: 'n-cache', kind: 'spawns', label: 'check cache' },
    },
    {
      seq: 13,
      branchId: 'main',
      ts: 1700000013000,
      actor: 'Antigravity',
      op: { op: 'add_edge', from: 'n-pool', to: 'n-fix', kind: 'supports', label: 'mitigate' },
    },
  ];

  return {
    widgetId,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'Checkout Incident Trace',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 620, h: 420 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            artifactId: 'graph-wheel-pinch-demo',
            version: 1,
          },
        },
        logicJs: 'export function toContext(state) { return state; }',
        viewJs: 'export function render() { return false; }',
        viewHtml: null,
      },
    ],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId,
          x: 120,
          y: 96,
          w: 620,
          h: 420,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'Checkout Incident Trace',
        subtitle: 'Wheel pan & pinch zoom verification',
        graph: {
          artifactId: 'graph-wheel-pinch-demo',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: 1700000000000 }],
          opsByBranch: { main: ops },
        },
      },
    },
  };
}

interface GraphViewportReadout {
  autoFit: string | null;
  scale: number;
  x: number;
  y: number;
  pctText: string;
  outerCanvasTransform: string;
  stageRect: { left: number; top: number; width: number; height: number } | null;
}

describe('L2: Living Graph Wheel Pan, Cursor-Anchored Pinch Zoom & Inspector Scroll Isolation (Issue #281)', () => {
  browserIt(
    'supports wheel pan, Shift+wheel horizontal pan, Ctrl/Meta+wheel & WebKit pinch zoom with anchor invariance and inspector scroll isolation in both card and focus modes',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 350 });
            const fixture = buildGraphGestureFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 400 });

            const cardSel = `[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]`;
            const focusSel = `[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]`;

            await page.waitFor(
              `(() => {
                const card = document.querySelector(${JSON.stringify(cardSel)});
                const scale = Number(card?.getAttribute('data-graph-scale') ?? '1');
                return card?.getAttribute('data-graph-auto-fit') === 'true' && scale > 0.25 && scale < 0.99;
              })()`,
              10_000,
            );

            const readGraphState = async (rootSelector: string): Promise<GraphViewportReadout> => {
              const raw = await page.evalJson<{
                autoFit: string | null;
                layerTransform: string;
                pctText: string;
                outerCanvasTransform: string;
                stageRect: { left: number; top: number; width: number; height: number } | null;
              }>(`(() => {
                const card = document.querySelector(${JSON.stringify(rootSelector)});
                const stage = card?.querySelector('[data-testid="graph-stage"]');
                const layer = card?.querySelector('[data-testid="graph-viewport-layer"]');
                const pctBtn = card?.querySelector('[data-testid="graph-zoom-100-btn"]');
                const outerStage = document.querySelector('.hybrid-canvas-stage');
                const r = stage?.getBoundingClientRect();
                return {
                  autoFit: card?.getAttribute('data-graph-auto-fit') ?? null,
                  layerTransform: layer ? layer.style.transform : '',
                  pctText: pctBtn?.textContent?.trim() ?? '',
                  outerCanvasTransform: outerStage ? outerStage.style.transform : '',
                  stageRect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
                };
              })()`);
              const parsed = parseTransform(raw.layerTransform);
              return {
                autoFit: raw.autoFit,
                scale: parsed.scale,
                x: parsed.x,
                y: parsed.y,
                pctText: raw.pctText,
                outerCanvasTransform: raw.outerCanvasTransform,
                stageRect: raw.stageRect,
              };
            };

            const verifyStageGestures = async (rootSelector: string, modeLabel: 'card' | 'focus') => {
              if (modeLabel === 'card') {
                // Issue #309: small-card Living Graph requires click-to-select/activate before capturing wheel/pinch
                const initiallyActive = await page.evalJson<string | null>(
                  `document.querySelector(${JSON.stringify(rootSelector)})?.getAttribute('data-graph-wheel-active') ?? null`,
                );
                expect(initiallyActive).toBe('false');

                const headerRect = await page.evalJson<{ x: number; y: number } | null>(`(() => {
                  const frame = document.querySelector('[data-widget-id="${fixture.widgetId}"] .widget-drag-bar');
                  const r = frame?.getBoundingClientRect();
                  return r ? { x: Math.round(r.left + 32), y: Math.round(r.top + r.height / 2) } : null;
                })()`);
                expect(headerRect).not.toBeNull();
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mousePressed',
                  x: headerRect!.x,
                  y: headerRect!.y,
                  button: 'left',
                  buttons: 1,
                  clickCount: 1,
                });
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mouseReleased',
                  x: headerRect!.x,
                  y: headerRect!.y,
                  button: 'left',
                  buttons: 0,
                  clickCount: 1,
                });
                await page.waitFor(
                  `document.querySelector(${JSON.stringify(rootSelector)})?.getAttribute('data-graph-wheel-active') === 'true'`,
                  5_000,
                );
              }

              const initial = await readGraphState(rootSelector);
              expect(initial.autoFit).toBe('true');
              expect(initial.stageRect).not.toBeNull();
              const stageRect = initial.stageRect!;
              const outerBefore = initial.outerCanvasTransform;

              // Pick an off-center cursor anchor inside the graph stage
              const cursorX = Math.round(stageRect.left + stageRect.width * 0.65);
              const cursorY = Math.round(stageRect.top + stageRect.height * 0.42);
              const anchorX = cursorX - stageRect.left;
              const anchorY = cursorY - stageRect.top;

              // 1. Diagonal two-finger / wheel pan exits autoFit and moves graph without moving outer canvas
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: cursorX,
                y: cursorY,
                deltaX: 60,
                deltaY: 45,
              });
              await sleep(80);
              const afterPan = await readGraphState(rootSelector);
              expect(afterPan.autoFit).toBe('false');
              expect(afterPan.x).toBeCloseTo(initial.x - 60, 1);
              expect(afterPan.y).toBeCloseTo(initial.y - 45, 1);
              expect(afterPan.scale).toBeCloseTo(initial.scale, 4);
              expect(afterPan.outerCanvasTransform).toBe(outerBefore);

              // 2. Shift + vertical wheel pans horizontally without touching Y or outer canvas
              const shiftPrevented = await page.evalJson<boolean>(`(() => {
                const stage = document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-stage"]');
                const evt = new WheelEvent('wheel', {
                  bubbles: true,
                  cancelable: true,
                  shiftKey: true,
                  clientX: ${cursorX},
                  clientY: ${cursorY},
                  deltaX: 0,
                  deltaY: 50,
                });
                stage.dispatchEvent(evt);
                return evt.defaultPrevented;
              })()`);
              await sleep(60);
              expect(shiftPrevented).toBe(true);
              const afterShiftWheel = await readGraphState(rootSelector);
              expect(afterShiftWheel.x).toBeCloseTo(afterPan.x - 50, 1);
              expect(afterShiftWheel.y).toBeCloseTo(afterPan.y, 1);
              expect(afterShiftWheel.outerCanvasTransform).toBe(outerBefore);

              // 3. Ctrl + wheel zooms smoothly around cursor anchor and updates live percentage badge
              const worldXBeforeCtrl = (anchorX - afterShiftWheel.x) / afterShiftWheel.scale;
              const worldYBeforeCtrl = (anchorY - afterShiftWheel.y) / afterShiftWheel.scale;

              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: cursorX,
                y: cursorY,
                modifiers: 2, // Ctrl
                deltaX: 0,
                deltaY: -24,
              });
              await sleep(80);
              const afterCtrlZoom = await readGraphState(rootSelector);
              expect(afterCtrlZoom.scale).toBeGreaterThan(afterShiftWheel.scale * 1.12);
              expect(afterCtrlZoom.pctText).toBe(`${Math.round(afterCtrlZoom.scale * 100)}%`);
              expect((anchorX - afterCtrlZoom.x) / afterCtrlZoom.scale).toBeCloseTo(
                worldXBeforeCtrl,
                1,
              );
              expect((anchorY - afterCtrlZoom.y) / afterCtrlZoom.scale).toBeCloseTo(
                worldYBeforeCtrl,
                1,
              );
              expect(afterCtrlZoom.outerCanvasTransform).toBe(outerBefore);

              // 4. Meta/Cmd + wheel zooms out smoothly back to previous scale
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: cursorX,
                y: cursorY,
                modifiers: 4, // Meta / Command
                deltaX: 0,
                deltaY: 24,
              });
              await sleep(80);
              const afterMetaZoomOut = await readGraphState(rootSelector);
              expect(afterMetaZoomOut.scale).toBeCloseTo(afterShiftWheel.scale, 2);
              expect(afterMetaZoomOut.outerCanvasTransform).toBe(outerBefore);

              // 5. WebKit gesturestart / gesturechange / gestureend + concurrent ctrl-wheel dedup
              const beforeGesture = await readGraphState(rootSelector);
              const worldXBeforeGesture = (anchorX - beforeGesture.x) / beforeGesture.scale;
              const worldYBeforeGesture = (anchorY - beforeGesture.y) / beforeGesture.scale;

              const gestureFlags = await page.evalJson<{
                startPrevented: boolean;
                change1Prevented: boolean;
                dupWheelPrevented: boolean;
                change2Prevented: boolean;
                endPrevented: boolean;
              }>(`(() => {
                const stage = document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-stage"]');
                const makeGesture = (type, scale) => {
                  const evt = new UIEvent(type, { bubbles: true, cancelable: true });
                  Object.defineProperty(evt, 'scale', { value: scale });
                  Object.defineProperty(evt, 'clientX', { value: ${cursorX} });
                  Object.defineProperty(evt, 'clientY', { value: ${cursorY} });
                  return evt;
                };

                const startEvt = makeGesture('gesturestart', 1);
                stage.dispatchEvent(startEvt);

                const change1 = makeGesture('gesturechange', 1.15);
                stage.dispatchEvent(change1);

                // Concurrent ctrlKey wheel inside dedup window must preventDefault but NOT double-zoom
                const dupWheel = new WheelEvent('wheel', {
                  bubbles: true,
                  cancelable: true,
                  ctrlKey: true,
                  clientX: ${cursorX},
                  clientY: ${cursorY},
                  deltaX: 0,
                  deltaY: -24,
                });
                stage.dispatchEvent(dupWheel);

                const change2 = makeGesture('gesturechange', 1.35);
                stage.dispatchEvent(change2);

                const endEvt = makeGesture('gestureend', 1.35);
                stage.dispatchEvent(endEvt);

                return {
                  startPrevented: startEvt.defaultPrevented,
                  change1Prevented: change1.defaultPrevented,
                  dupWheelPrevented: dupWheel.defaultPrevented,
                  change2Prevented: change2.defaultPrevented,
                  endPrevented: endEvt.defaultPrevented,
                };
              })()`);
              await sleep(80);
              expect(gestureFlags).toEqual({
                startPrevented: true,
                change1Prevented: true,
                dupWheelPrevented: true,
                change2Prevented: true,
                endPrevented: true,
              });

              const afterGesture = await readGraphState(rootSelector);
              expect(afterGesture.scale).toBeCloseTo(beforeGesture.scale * 1.35, 2);
              expect((anchorX - afterGesture.x) / afterGesture.scale).toBeCloseTo(
                worldXBeforeGesture,
                1,
              );
              expect((anchorY - afterGesture.y) / afterGesture.scale).toBeCloseTo(
                worldYBeforeGesture,
                1,
              );
              expect(afterGesture.outerCanvasTransform).toBe(outerBefore);

              // 6. Open node detail drawer and verify wheel scrolls drawer natively without panning graph or outer canvas
              await page.evalJson(`(() => {
                document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-node-n-alert"]')?.click();
                return true;
              })()`);
              await page.waitFor(
                `Boolean(document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-node-detail"] .artifact-graph-detail-body'))`,
                5_000,
              );

              const detailInfo = await page.evalJson<{
                pt: { x: number; y: number } | null;
                hasOverflow: boolean;
              }>(`(() => {
                const body = document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-node-detail"] .artifact-graph-detail-body');
                if (body && body.scrollHeight <= body.clientHeight + 20) {
                  body.style.maxHeight = '140px';
                }
                const rect = body?.getBoundingClientRect();
                return {
                  pt: rect ? { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) } : null,
                  hasOverflow: Boolean(body && body.scrollHeight > body.clientHeight + 1),
                };
              })()`);
              expect(detailInfo.hasOverflow).toBe(true);
              expect(detailInfo.pt).not.toBeNull();

              const beforeDetailScroll = await readGraphState(rootSelector);
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: detailInfo.pt!.x,
                y: detailInfo.pt!.y,
                deltaX: 0,
                deltaY: 160,
              });
              await sleep(80);
              const detailScrollTop = await page.evalJson<number>(
                `document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-node-detail"] .artifact-graph-detail-body')?.scrollTop ?? 0`,
              );
              const afterDetailScroll = await readGraphState(rootSelector);
              expect(detailScrollTop).toBeGreaterThan(0);
              expect(afterDetailScroll.x).toBeCloseTo(beforeDetailScroll.x, 1);
              expect(afterDetailScroll.y).toBeCloseTo(beforeDetailScroll.y, 1);
              expect(afterDetailScroll.scale).toBeCloseTo(beforeDetailScroll.scale, 4);
              expect(afterDetailScroll.outerCanvasTransform).toBe(outerBefore);

              // Close detail drawer
              await page.evalJson(`(() => {
                document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-node-detail-close"]')?.click();
                return true;
              })()`);
              await sleep(60);

              if (modeLabel === 'focus') {
                // Double-clicking blank area in focus mode resets autoFit
                await page.evalJson(`(() => {
                  const stage = document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-stage"]');
                  stage?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  return true;
                })()`);
                await page.waitFor(
                  `document.querySelector(${JSON.stringify(rootSelector)})?.getAttribute('data-graph-auto-fit') === 'true'`,
                  5_000,
                );
              } else {
                // Click Fit button in card mode restores autoFit
                await page.evalJson(`(() => {
                  document.querySelector(${JSON.stringify(rootSelector)} + ' [data-testid="graph-fit-btn"]')?.click();
                  return true;
                })()`);
                await page.waitFor(
                  `document.querySelector(${JSON.stringify(rootSelector)})?.getAttribute('data-graph-auto-fit') === 'true'`,
                  5_000,
                );
              }
            };

            // Verify Card mode
            await verifyStageGestures(cardSel, 'card');

            // Open Focus Fullscreen modal and verify Focus mode
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(focusSel)}))`, 10_000);
            await sleep(200);

            await verifyStageGestures(focusSel, 'focus');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
