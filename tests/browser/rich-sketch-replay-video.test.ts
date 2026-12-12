import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_RICH_HISTORY_KEY = 'pulse-hub:preview:rich-history';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_329_SCREENSHOTS === '1';

async function maybeCaptureScreenshot(
  cdp: { send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> },
  filename: string,
): Promise<void> {
  if (!CAPTURE_SCREENSHOTS) return;
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const res = await cdp.send<{ data?: string }>('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  if (res?.data) {
    fs.writeFileSync(path.join(outDir, filename), Buffer.from(res.data, 'base64'));
  }
}

function buildIssue329Fixture() {
  const widgetId = 'com.pulsehub.artifact.arch-evolution-329';
  const artifactId = 'arch-evolution-329';

  const step1Shapes = [
    {
      id: 'sh-client',
      kind: 'rect',
      x: 42,
      y: 26,
      w: 170,
      h: 64,
      text: 'WebView 画布端',
      color: 'blue',
      fill: true,
    },
    {
      id: 'sh-ipc',
      kind: 'rect',
      x: 320,
      y: 26,
      w: 170,
      h: 64,
      text: 'Tauri Bridge',
      color: 'teal',
      fill: true,
    },
  ];

  const step2Shapes = [
    ...step1Shapes,
    {
      id: 'sh-arrow-1',
      kind: 'arrow',
      x: 127,
      y: 90,
      w: 0,
      h: 95,
      points: [
        [127, 90],
        [127, 185],
      ],
      label: 'Patch',
      color: 'accent',
    },
    {
      id: 'sh-bus',
      kind: 'rect',
      x: 42,
      y: 185,
      w: 448,
      h: 72,
      text: '增量步骤与备注追踪管道',
      color: 'purple',
      fill: true,
    },
  ];

  const step3Shapes = [
    ...step2Shapes,
    {
      id: 'sh-arrow-2',
      kind: 'arrow',
      x: 266,
      y: 257,
      w: 0,
      h: 95,
      points: [
        [266, 257],
        [266, 352],
      ],
      label: 'Step 1..120',
      color: 'green',
    },
    {
      id: 'sh-sqlite',
      kind: 'rect',
      x: 42,
      y: 352,
      w: 448,
      h: 74,
      text: '本地快照存储与按步还原',
      color: 'green',
      fill: true,
    },
  ];

  const headerBlock = {
    id: 'blk-header',
    type: 'text',
    variant: 'h2',
    text: 'Rich / Sketch 按步演进与视频运镜方案',
  };
  const kpiBlock = {
    id: 'blk-kpi-row',
    type: 'row',
    children: [
      { id: 'blk-kpi-steps', type: 'kpi', label: '历史容量上限', value: '120 步', tone: 'accent' },
      { id: 'blk-kpi-fps', type: 'kpi', label: '静止节能策略', value: '静止零重绘', tone: 'success' },
    ],
  };
  const step1Sketch = {
    id: 'blk-arch-sketch',
    type: 'sketch',
    title: '端到端演进架构白板',
    subtitle: '每步新增图元触发描边绘入与跟焦运镜',
    width: 540,
    height: 455,
    style: 'clean',
    shapes: step1Shapes,
  };
  const step2Sketch = { ...step1Sketch, shapes: step2Shapes };
  const step3Sketch = { ...step1Sketch, style: 'hand', shapes: step3Shapes };
  const conclusionAlert = {
    id: 'blk-conclusion',
    type: 'alert',
    tone: 'success',
    title: '步骤快照与零依赖视频管线就绪',
    message: '支持专注时间轴步进、1×/1.5×/2× 倍速回放，以及 WebCodecs MP4 / WebM 运镜导出。',
  };

  const step1State = {
    title: '演进白板产物示例',
    blocks: [headerBlock, kpiBlock, step1Sketch],
  };
  const step2State = {
    title: '演进白板产物示例',
    blocks: [headerBlock, kpiBlock, step2Sketch],
  };
  const step3State = {
    title: '演进白板产物示例',
    blocks: [headerBlock, kpiBlock, step3Sketch],
  };
  const step4State = {
    title: '演进白板产物示例',
    blocks: [headerBlock, kpiBlock, step3Sketch, conclusionAlert],
  };

  const richHistory = {
    [artifactId]: {
      artifactId,
      widgetId,
      steps: [
        {
          seq: 1,
          ts: 1_700_100_001_000,
          note: 'Step 1: 建立前端与桥接入口',
          addedBlockIds: ['blk-header', 'blk-kpi-row', 'blk-arch-sketch'],
          addedShapeIds: ['sh-client', 'sh-ipc'],
          state: step1State,
        },
        {
          seq: 2,
          ts: 1_700_100_002_000,
          note: 'Step 2: 接入增量 Patch 与事件总线',
          addedBlockIds: [],
          addedShapeIds: ['sh-arrow-1', 'sh-bus'],
          state: step2State,
        },
        {
          seq: 3,
          ts: 1_700_100_003_000,
          note: 'Step 3: 持久化 120 步快照与手绘描边',
          addedBlockIds: [],
          addedShapeIds: ['sh-arrow-2', 'sh-sqlite'],
          state: step3State,
        },
        {
          seq: 4,
          ts: 1_700_100_004_000,
          note: 'Step 4: 输出回放与视频运镜结论',
          addedBlockIds: ['blk-conclusion'],
          addedShapeIds: [],
          state: step4State,
        },
      ],
    },
  };

  const canvases = [{ id: 'default', name: 'Workspace', sortOrder: 0 }];
  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: '演进白板产物示例',
        version: '1.0.0',
        description: 'Rich / Sketch 4-step evolution fixture for #329',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 620, h: 480 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId,
          version: 4,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
  ];
  const layoutsByCanvas = {
    default: [
      {
        canvasId: 'default',
        widgetId,
        x: 36,
        y: 28,
        w: 620,
        h: 480,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
  };
  const states = { [widgetId]: step4State };

  return {
    widgetId,
    artifactId,
    canvases,
    customWidgets,
    layoutsByCanvas,
    states,
    richHistory,
  };
}

describe('L3: Rich / Sketch Step History Replay & Camera-Pan Video Export (#329)', () => {
  browserIt(
    'steps through 4-step history via slider & playback (forward draw-in only, 0 FPS idle) and exports decodable video',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildIssue329Fixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, 'obsidian');
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                activeCanvasId: 'default',
                locale: 'zh-CN',
                themeId: 'obsidian',
                developerMode: false,
              }));
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              localStorage.setItem(${JSON.stringify(PREVIEW_RICH_HISTORY_KEY)}, ${JSON.stringify(JSON.stringify(fixture.richHistory))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 900 });
            await sleep(850);

            // 1. Canvas card mode: 0 FPS settled, zero jargon, collapsible card replay bar expands cleanly
            const cardCheck = await page.evalJson<{
              hasToggleBtn: boolean;
              settled: string | null;
              runningAnimations: number;
              cardText: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];
              return {
                hasToggleBtn: Boolean(card?.querySelector('[data-testid="rich-replay-toggle-btn"]')),
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                runningAnimations: anims.length,
                cardText: card?.textContent ?? '',
              };
            })()`);

            expect(cardCheck.hasToggleBtn).toBe(true);
            expect(cardCheck.settled).toBe('true');
            expect(cardCheck.runningAnimations).toBe(0);
            for (const jargon of ['0 FPS', 'canvas-worker', 'com.pulsehub.', '--ph-']) {
              expect(cardCheck.cardText).not.toContain(jargon);
            }

            // Expand card-level replay bar and verify Step 4 / 4 counter, then open Focus Modal
            const openedFocus = await page.evalJson<{
              cardCounter: string;
              modalOpened: boolean;
              focusCounter: string;
              focusTotalAttr: string | null;
              focusShapeCount: number;
            }>(`(async () => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              card?.querySelector('[data-testid="rich-replay-toggle-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              const cardCounter = card?.querySelector('[data-testid="rich-replay-counter"]')?.textContent ?? '';
              card?.querySelector('[data-testid="artifact-focus-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 250));
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
              return {
                cardCounter,
                modalOpened: Boolean(modal),
                focusCounter: modal?.querySelector('[data-testid="rich-replay-counter"]')?.textContent ?? '',
                focusTotalAttr: richView?.getAttribute('data-rich-total-steps') ?? null,
                focusShapeCount: modal?.querySelectorAll('[data-testid="schema-sketch-shape"]').length ?? 0,
              };
            })()`);

            expect(openedFocus.cardCounter).toContain('4');
            expect(openedFocus.modalOpened).toBe(true);
            expect(openedFocus.focusCounter).toContain('4');
            expect(openedFocus.focusTotalAttr).toBe('4');
            expect(openedFocus.focusShapeCount).toBe(6);

            await maybeCaptureScreenshot(page.cdp, 'issue-329-focus-latest.png');

            // 2. Scrub slider backward to Step 1 -> backward renders statically (2 shapes, conclusion absent, 0 running anims)
            const scrubStep1 = await page.evalJson<{
              stepAttr: string | null;
              historicalAttr: string | null;
              noteText: string;
              shapeCount: number;
              settled: string | null;
              hasLatestBtn: boolean;
              hasConclusion: boolean;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const slider = modal?.querySelector('[data-testid="rich-replay-slider"]');
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
              setter?.call(slider, '0');
              slider?.dispatchEvent(new Event('input', { bubbles: true }));
              slider?.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 220));
              const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
              const sketch = modal?.querySelector('[data-testid="schema-sketch"]');
              return {
                stepAttr: richView?.getAttribute('data-rich-step') ?? null,
                historicalAttr: richView?.getAttribute('data-rich-historical') ?? null,
                noteText: modal?.querySelector('[data-testid="rich-replay-note"]')?.textContent ?? '',
                shapeCount: modal?.querySelectorAll('[data-testid="schema-sketch-shape"]').length ?? 0,
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                hasLatestBtn: Boolean(modal?.querySelector('[data-testid="rich-replay-latest-btn"]')),
                hasConclusion: (modal?.textContent ?? '').includes('步骤快照与零依赖视频管线就绪'),
              };
            })()`);

            expect(scrubStep1.stepAttr).toBe('1');
            expect(scrubStep1.historicalAttr).toBe('true');
            expect(scrubStep1.noteText).toContain('Step 1');
            expect(scrubStep1.shapeCount).toBe(2);
            expect(scrubStep1.settled).toBe('true');
            expect(scrubStep1.hasLatestBtn).toBe(true);
            expect(scrubStep1.hasConclusion).toBe(false);

            await maybeCaptureScreenshot(page.cdp, 'issue-329-focus-step1.png');

            // 3. Click Next (Step 1 -> Step 2 forward) -> ONLY Step 2 added shapes animate (data-entering="true")
            const forwardStep2 = await page.evalJson<{
              stepAttr: string | null;
              shapeCount: number;
              enteringIds: string[];
              nonEnteringIds: string[];
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              modal?.querySelector('[data-testid="rich-replay-next-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
              const shapes = Array.from(modal?.querySelectorAll('[data-testid="schema-sketch-shape"]') ?? []);
              return {
                stepAttr: richView?.getAttribute('data-rich-step') ?? null,
                shapeCount: shapes.length,
                enteringIds: shapes.filter((el) => el.getAttribute('data-entering') === 'true').map((el) => el.getAttribute('data-shape-id') ?? ''),
                nonEnteringIds: shapes.filter((el) => el.getAttribute('data-entering') !== 'true').map((el) => el.getAttribute('data-shape-id') ?? ''),
              };
            })()`);

            expect(forwardStep2.stepAttr).toBe('2');
            expect(forwardStep2.shapeCount).toBe(4);
            expect(forwardStep2.enteringIds.sort()).toEqual(['sh-arrow-1', 'sh-bus']);
            expect(forwardStep2.nonEnteringIds.sort()).toEqual(['sh-client', 'sh-ipc']);

            await maybeCaptureScreenshot(page.cdp, 'issue-329-focus-step2-drawin.png');

            // Wait for draw-in settle -> strict 0 FPS idle
            await sleep(950);
            const settledAfterStep2 = await page.evalJson<{
              settled: string | null;
              runningAnimations: number;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const sketch = modal?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];
              return {
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                runningAnimations: anims.length,
              };
            })()`);
            expect(settledAfterStep2.settled).toBe('true');
            expect(settledAfterStep2.runningAnimations).toBe(0);

            // 4. Cycle speed 1× -> 1.5× -> 2×, jump to latest, then click Play -> completes at Step 4 and stops cleanly at 0 FPS
            const playResult = await page.evalJson<{
              speedLabelAfterTwoClicks: string;
              startedPlaying: string | null;
              finalStep: string | null;
              finalPlaying: string | null;
              finalHistorical: string | null;
              finalSettled: string | null;
              finalRunningAnimations: number;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const speedBtn = modal?.querySelector('[data-testid="rich-replay-speed-btn"]');
              speedBtn?.click();
              await new Promise((r) => setTimeout(r, 40));
              speedBtn?.click();
              await new Promise((r) => setTimeout(r, 40));
              const speedLabelAfterTwoClicks = speedBtn?.textContent?.trim() ?? '';

              modal?.querySelector('[data-testid="rich-replay-latest-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 80));

              modal?.querySelector('[data-testid="rich-replay-play-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
              const startedPlaying = richView?.getAttribute('data-rich-playing') ?? null;

              // At 2x speed (550ms/step across 3 intervals = ~1650ms), poll until auto-stopped at Step 4
              const deadline = Date.now() + 6000;
              while (Date.now() < deadline) {
                if (
                  richView?.getAttribute('data-rich-playing') === 'false' &&
                  richView?.getAttribute('data-rich-step') === '4'
                ) {
                  break;
                }
                await new Promise((r) => setTimeout(r, 120));
              }

              await new Promise((r) => setTimeout(r, 950));
              const sketch = modal?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];

              return {
                speedLabelAfterTwoClicks,
                startedPlaying,
                finalStep: richView?.getAttribute('data-rich-step') ?? null,
                finalPlaying: richView?.getAttribute('data-rich-playing') ?? null,
                finalHistorical: richView?.getAttribute('data-rich-historical') ?? null,
                finalSettled: sketch?.getAttribute('data-sketch-settled') ?? null,
                finalRunningAnimations: anims.length,
              };
            })()`);

            expect(playResult.speedLabelAfterTwoClicks).toBe('2×');
            expect(playResult.startedPlaying).toBe('true');
            expect(playResult.finalStep).toBe('4');
            expect(playResult.finalPlaying).toBe('false');
            expect(playResult.finalHistorical).toBe('false');
            expect(playResult.finalSettled).toBe('true');
            expect(playResult.finalRunningAnimations).toBe(0);

            // 5. Trigger Focus Video Export (`rich-export-video-btn`) and Sketch Toolbar Export (`sketch-export-video-btn`),
            // verifying both generate valid non-empty decodable MP4/WebM Blobs with rendered pixels!
            const exportVerification = await page.evalJson<{
              richExport: {
                filename: string;
                size: number;
                mimeType: string;
                decodedWidth: number;
                decodedHeight: number;
                decodedDuration: number;
                nonBlankPixels: number;
              };
              sketchExport: {
                filename: string;
                size: number;
                mimeType: string;
                decodedWidth: number;
                decodedHeight: number;
                decodedDuration: number;
                nonBlankPixels: number;
              };
            }>(`(async () => {
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              const origClick = HTMLAnchorElement.prototype.click;

              async function probeBlobVideo(blob) {
                const url = origCreateObjectURL(blob);
                try {
                  const video = document.createElement('video');
                  video.muted = true;
                  video.playsInline = true;
                  video.preload = 'auto';
                  video.src = url;
                  await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('video metadata timeout')), 10000);
                    video.onloadeddata = () => {
                      clearTimeout(timer);
                      resolve(true);
                    };
                    video.onerror = () => {
                      clearTimeout(timer);
                      reject(new Error('video decode error'));
                    };
                  });
                  const probeCanvas = document.createElement('canvas');
                  probeCanvas.width = 160;
                  probeCanvas.height = 90;
                  const pctx = probeCanvas.getContext('2d');
                  const countNonBlank = () => {
                    pctx.clearRect(0, 0, 160, 90);
                    pctx.drawImage(video, 0, 0, 160, 90);
                    const img = pctx.getImageData(0, 0, 160, 90).data;
                    let count = 0;
                    for (let i = 0; i < img.length; i += 4) {
                      if (img[i] + img[i + 1] + img[i + 2] > 20) count += 1;
                    }
                    return count;
                  };

                  let nonBlankPixels = countNonBlank();
                  if (nonBlankPixels <= 100) {
                    const seekTarget = Number.isFinite(video.duration) && video.duration > 0.2
                      ? Math.min(0.25, video.duration * 0.25)
                      : 0.1;
                    await new Promise((resolve) => {
                      const timer = setTimeout(() => resolve(false), 3000);
                      video.onseeked = () => {
                        clearTimeout(timer);
                        resolve(true);
                      };
                      try {
                        video.currentTime = seekTarget;
                      } catch {
                        clearTimeout(timer);
                        resolve(false);
                      }
                    });
                    nonBlankPixels = countNonBlank();
                    if (nonBlankPixels <= 100) {
                      try {
                        await video.play();
                      } catch {
                        // Ignore autoplay failure
                      }
                      const deadline = Date.now() + 2500;
                      while (Date.now() < deadline && nonBlankPixels <= 100) {
                        await new Promise((r) => setTimeout(r, 50));
                        nonBlankPixels = countNonBlank();
                      }
                      video.pause();
                    }
                  }
                  probeCanvas.width = 0;
                  probeCanvas.height = 0;
                  return {
                    decodedWidth: video.videoWidth,
                    decodedHeight: video.videoHeight,
                    decodedDuration: Number.isFinite(video.duration) ? video.duration : 0,
                    nonBlankPixels,
                  };
                } finally {
                  URL.revokeObjectURL(url);
                }
              }

              async function runClickExport(btnSelector) {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
                let capturedBlob = null;
                let capturedFilename = '';
                URL.createObjectURL = (obj) => {
                  if (obj instanceof Blob) capturedBlob = obj;
                  return origCreateObjectURL(obj);
                };
                HTMLAnchorElement.prototype.click = function () {
                  if (this.download) capturedFilename = this.download;
                };
                try {
                  modal?.querySelector(btnSelector)?.click();
                  const deadline = Date.now() + 30000;
                  while (Date.now() < deadline) {
                    if (capturedBlob && richView?.getAttribute('data-rich-export-state') === 'done') {
                      break;
                    }
                    if (richView?.getAttribute('data-rich-export-state') === 'error') {
                      throw new Error('Rich export reported error state: ' + (modal?.textContent ?? ''));
                    }
                    await new Promise((r) => setTimeout(r, 120));
                  }
                } finally {
                  URL.createObjectURL = origCreateObjectURL;
                  HTMLAnchorElement.prototype.click = origClick;
                }
                if (!capturedBlob) {
                  throw new Error('No video Blob captured for ' + btnSelector);
                }
                const decoded = await probeBlobVideo(capturedBlob);
                return {
                  filename: capturedFilename,
                  size: capturedBlob.size,
                  mimeType: capturedBlob.type,
                  ...decoded,
                };
              }

              const richExport = await runClickExport('[data-testid="rich-export-video-btn"]');
              const sketchExport = await runClickExport('[data-testid="sketch-export-video-btn"]');
              return { richExport, sketchExport };
            })()`);

            for (const entry of [exportVerification.richExport, exportVerification.sketchExport]) {
              expect(entry.size).toBeGreaterThan(2000);
              expect(entry.filename).toMatch(/\.(mp4|webm)$/i);
              expect(entry.decodedWidth).toBeGreaterThanOrEqual(640);
              expect(entry.decodedHeight).toBeGreaterThanOrEqual(360);
              expect(entry.decodedDuration).toBeGreaterThan(0.5);
              expect(entry.nonBlankPixels).toBeGreaterThan(100);
            }

            await maybeCaptureScreenshot(page.cdp, 'issue-329-export-complete.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 860 } },
        );
      });
    },
    90_000,
  );
});
