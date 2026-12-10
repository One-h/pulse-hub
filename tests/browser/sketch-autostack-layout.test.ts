import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_328_SCREENSHOTS === '1';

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

function buildAutoStackBoardSketch() {
  return {
    type: 'sketch',
    id: 'autostack-board-328',
    title: '伴随观察者 · 竖向方案演进白板',
    subtitle: 'layout: "stack" · 省略 x/y/h · 自动折行撑高与双列对比',
    width: 560,
    style: 'clean',
    layout: 'stack',
    shapes: [
      {
        id: 'grp-triage',
        kind: 'rect',
        label: '阶段一 · 根因定位与上下文收敛',
        color: 'blue',
        dashed: true,
      },
      {
        id: 'step-locate',
        kind: 'rect',
        group: 'grp-triage',
        label: '症状与边界排查',
        text: '主会话输出线性推进流：P95 render latency 从 140ms 降至 18ms，但长中英文混排卡片在自由坐标模式下容易溢出边界。',
        color: 'teal',
        fill: true,
      },
      {
        id: 'step-note',
        kind: 'text',
        group: 'grp-triage',
        text: '策略结论：仅多分支排障/证伪场景用 Living Graph，线性进度与对比看板默认走 rich + sketch(stack)。',
        color: 'violet',
        size: 12,
      },
      {
        id: 'grp-compare',
        kind: 'rect',
        label: '阶段二 · 架构对比（columns: 2）',
        color: 'gray',
        dashed: true,
        columns: 2,
      },
      {
        id: 'cmp-old',
        kind: 'rect',
        group: 'grp-compare',
        label: '旧版自由白板',
        text: '模型需估算 x/y/w/h\n多段中文折行后易互相遮挡或裁切',
        color: 'orange',
        fill: true,
      },
      {
        id: 'cmp-new',
        kind: 'rect',
        group: 'grp-compare',
        label: '新版 Auto-Stack',
        text: '按 wrapSketchText 实际行数计算高度\n分组自动包裹 + 纵向箭头平滑连接',
        color: 'green',
        fill: true,
      },
      {
        id: 'focus-outcome',
        kind: 'ellipse',
        label: '验收结论',
        text: '零重叠 · 零文字裁切 · 静止 0 FPS\nSVG / 2x PNG 导出完全可用',
        color: 'green',
        fill: true,
        size: 13,
      },
      {
        id: 'arrow-stage-1-2',
        kind: 'arrow',
        from: 'grp-triage',
        to: 'grp-compare',
        label: '演进对比',
        color: 'blue',
      },
      {
        id: 'arrow-stage-2-3',
        kind: 'arrow',
        from: 'cmp-new',
        to: 'focus-outcome',
        label: '收敛达成',
        color: 'green',
      },
    ],
  };
}

function buildIssue328Fixture() {
  const stackWidgetId = 'com.pulsehub.artifact.autostack-board-328';
  const sessionId = 'acp-328-observer-demo';

  const canvases = [{ id: 'default', name: 'Issue 328 Auto-Stack QA', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: stackWidgetId,
        name: '伴随观察者 · 竖向演进白板',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 620, h: 720 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'autostack-board-328',
          sourceSessionId: sessionId,
          version: 1,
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
        widgetId: stackWidgetId,
        x: 36,
        y: 28,
        w: 620,
        h: 720,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
    ],
  };

  const states = {
    [stackWidgetId]: {
      title: '伴随观察者 · 竖向方案演进白板',
      subtitle: 'rich + sketch(layout: "stack") 实时增量演进',
      badge: '演进中',
      badgeTone: 'success',
      blocks: [buildAutoStackBoardSketch()],
    },
  };

  const sessions = [
    {
      sessionId,
      canvasId: 'default',
      title: '主会话协作流',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      x: 684,
      y: 28,
      w: 440,
      h: 220,
      visible: true,
      zIndex: 1,
      pinned: false,
      status: 'done',
      autoDeliverArtifacts: true,
      createdAt: 1000,
      updatedAt: 2000,
      timeline: [
        {
          id: 'u-1',
          kind: 'user',
          text: '推进方案演进并自动维护竖向白板',
          ts: 1000,
        },
        {
          id: 'a-1',
          kind: 'assistant',
          text: '已生成竖向 Auto-Stack 白板（含分组框、双列对比、纵向箭头与椭圆焦点），零重叠且静止 0 FPS。',
          ts: 2000,
        },
      ],
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions, stackWidgetId, sessionId };
}

describe('L3: SchemaCard sketch Auto-Stack Browser Visual QA (#328)', () => {
  browserIt(
    'renders stack sketch without x/y/h with zero overlap, zero text clipping, clean/hand toggle, SVG/PNG export, and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue328Fixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, 'obsidian');
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                activeCanvasId: 'default',
                locale: 'zh-CN',
                themeId: 'obsidian',
                developerMode: false
              }));
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.sessions))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 950 });
            await sleep(850);

            const inspection = await page.evalJson<{
              layoutAttr: string | null;
              styleAttr: string | null;
              settled: string | null;
              runningAnimations: number;
              viewBoxH: number;
              svgRectH: number;
              leafOverlapCount: number;
              clippedTexts: string[];
              cmpSameRow: boolean;
              triageContainmentOk: boolean;
              compareContainmentOk: boolean;
              cleanStrokeD: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.stackWidgetId}"]');
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const vb = svg?.getAttribute('viewBox')?.split(' ').map(Number) ?? [0, 0, 0, 0];
              const vbW = vb[2] || 560;
              const vbH = vb[3] || 340;
              const svgRect = svg?.getBoundingClientRect();

              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];

              const shapeNodes = Array.from(sketch?.querySelectorAll('[data-testid="schema-sketch-shape"]') ?? []);
              const boxMap = new Map();
              for (const g of shapeNodes) {
                const id = g.getAttribute('data-shape-id');
                const kind = g.getAttribute('data-shape-kind');
                if (!id || kind === 'arrow' || kind === 'line') continue;
                const strokeEl = g.querySelector('.schema-sketch-stroke-path');
                if (strokeEl && typeof strokeEl.getBBox === 'function') {
                  const b = strokeEl.getBBox();
                  boxMap.set(id, { id, kind, x: b.x, y: b.y, w: b.width, h: b.height });
                } else {
                  const textEl = g.querySelector('.schema-sketch-text');
                  if (textEl && typeof textEl.getBBox === 'function') {
                    const b = textEl.getBBox();
                    boxMap.set(id, { id, kind, x: b.x, y: b.y, w: b.width, h: b.height });
                  }
                }
              }

              const leafIds = ['step-locate', 'step-note', 'cmp-old', 'cmp-new', 'focus-outcome'];
              let leafOverlapCount = 0;
              for (let i = 0; i < leafIds.length; i++) {
                for (let j = i + 1; j < leafIds.length; j++) {
                  const a = boxMap.get(leafIds[i]);
                  const b = boxMap.get(leafIds[j]);
                  if (a && b && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
                    leafOverlapCount += 1;
                  }
                }
              }

              const clippedTexts = [];
              for (const g of shapeNodes) {
                const id = g.getAttribute('data-shape-id');
                const kind = g.getAttribute('data-shape-kind');
                const box = id ? boxMap.get(id) : null;
                for (const tEl of Array.from(g.querySelectorAll('text'))) {
                  if (typeof tEl.getBBox !== 'function') continue;
                  const tb = tEl.getBBox();
                  if (tb.x < 0 || tb.y < 0 || tb.x + tb.width > vbW + 1 || tb.y + tb.height > vbH + 1) {
                    clippedTexts.push(id + ':viewBox:' + tEl.textContent);
                  }
                  if (box && kind !== 'text' && kind !== 'arrow' && !tEl.classList.contains('schema-sketch-badge-text')) {
                    if (
                      tb.x < box.x - 2 ||
                      tb.y < box.y - 2 ||
                      tb.x + tb.width > box.x + box.w + 2 ||
                      tb.y + tb.height > box.y + box.h + 2
                    ) {
                      clippedTexts.push(id + ':shape:' + tEl.textContent);
                    }
                  }
                }
              }

              const grpTriage = boxMap.get('grp-triage');
              const stepLocate = boxMap.get('step-locate');
              const stepNote = boxMap.get('step-note');
              const grpCompare = boxMap.get('grp-compare');
              const cmpOld = boxMap.get('cmp-old');
              const cmpNew = boxMap.get('cmp-new');

              const triageContainmentOk = Boolean(
                grpTriage && stepLocate && stepNote &&
                stepLocate.x >= grpTriage.x &&
                stepLocate.x + stepLocate.w <= grpTriage.x + grpTriage.w &&
                stepLocate.y >= grpTriage.y &&
                stepNote.y + stepNote.h <= grpTriage.y + grpTriage.h
              );
              const compareContainmentOk = Boolean(
                grpCompare && cmpOld && cmpNew &&
                cmpOld.x >= grpCompare.x &&
                cmpNew.x + cmpNew.w <= grpCompare.x + grpCompare.w &&
                cmpOld.y >= grpCompare.y &&
                cmpNew.y + cmpNew.h <= grpCompare.y + grpCompare.h
              );
              const cmpSameRow = Boolean(
                cmpOld && cmpNew && Math.abs(cmpOld.y - cmpNew.y) < 2 && cmpOld.x + cmpOld.w < cmpNew.x
              );
              const firstStroke = sketch?.querySelector('[data-shape-id="cmp-new"] .schema-sketch-stroke-path');

              return {
                layoutAttr: sketch?.getAttribute('data-sketch-layout') ?? null,
                styleAttr: sketch?.getAttribute('data-sketch-style') ?? null,
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                runningAnimations: anims.length,
                viewBoxH: vbH,
                svgRectH: Math.round(svgRect?.height ?? 0),
                leafOverlapCount,
                clippedTexts,
                cmpSameRow,
                triageContainmentOk,
                compareContainmentOk,
                cleanStrokeD: firstStroke?.getAttribute('d') ?? '',
              };
            })()`);

            expect(inspection.layoutAttr).toBe('stack');
            expect(inspection.styleAttr).toBe('clean');
            expect(inspection.settled).toBe('true');
            expect(inspection.runningAnimations).toBe(0);
            expect(inspection.viewBoxH).toBeGreaterThan(420);
            expect(inspection.svgRectH).toBeGreaterThan(400);
            expect(inspection.leafOverlapCount).toBe(0);
            expect(inspection.clippedTexts).toEqual([]);
            expect(inspection.cmpSameRow).toBe(true);
            expect(inspection.triageContainmentOk).toBe(true);
            expect(inspection.compareContainmentOk).toBe(true);

            await maybeCaptureScreenshot(page.cdp, 'issue-328-autostack-clean.png');

            // Switch to Hand style and verify deterministic path swap + capture comparison screenshot
            const handCheck = await page.evalJson<{
              styleAttr: string | null;
              handStrokeD: string;
            }>(`(async () => {
              const card = document.querySelector('[data-widget-id="${fixture.stackWidgetId}"]');
              card?.querySelector('[data-testid="sketch-style-hand-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 140));
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const firstStroke = sketch?.querySelector('[data-shape-id="cmp-new"] .schema-sketch-stroke-path');
              return {
                styleAttr: sketch?.getAttribute('data-sketch-style') ?? null,
                handStrokeD: firstStroke?.getAttribute('d') ?? '',
              };
            })()`);

            expect(handCheck.styleAttr).toBe('hand');
            expect(handCheck.handStrokeD.length).toBeGreaterThan(20);
            expect(handCheck.handStrokeD).not.toBe(inspection.cleanStrokeD);

            await maybeCaptureScreenshot(page.cdp, 'issue-328-autostack-hand.png');

            // Verify both SVG and PNG export buttons succeed on layout: "stack"
            const exportCheck = await page.evalJson<{
              svgName: string;
              svgLen: number;
              svgHasResolvedHeight: boolean;
              pngName: string;
              pngType: string;
              pngSize: number;
            }>(`(async () => {
              const downloads = [];
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              const origClick = HTMLAnchorElement.prototype.click;
              const blobMap = new Map();
              URL.createObjectURL = (blob) => {
                const url = origCreateObjectURL(blob);
                blobMap.set(url, blob);
                return url;
              };
              HTMLAnchorElement.prototype.click = function () {
                if (this.download) {
                  downloads.push({ name: this.download, blob: blobMap.get(this.href) ?? null });
                }
              };
              try {
                const card = document.querySelector('[data-widget-id="${fixture.stackWidgetId}"]');
                card?.querySelector('[data-testid="sketch-export-svg-btn"]')?.click();
                card?.querySelector('[data-testid="sketch-export-png-btn"]')?.click();
                const deadline = Date.now() + 2500;
                while (downloads.length < 2 && Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 40));
                }
              } finally {
                URL.createObjectURL = origCreateObjectURL;
                HTMLAnchorElement.prototype.click = origClick;
              }
              const svgItem = downloads.find((d) => d.name.endsWith('.svg'));
              const pngItem = downloads.find((d) => d.name.endsWith('.png'));
              const svgText = svgItem?.blob ? await svgItem.blob.text() : '';
              return {
                svgName: svgItem?.name ?? '',
                svgLen: svgText.length,
                svgHasResolvedHeight: svgText.includes('height="' + ${inspection.viewBoxH} + '"'),
                pngName: pngItem?.name ?? '',
                pngType: pngItem?.blob?.type ?? '',
                pngSize: pngItem?.blob?.size ?? 0,
              };
            })()`);

            expect(exportCheck.svgName.endsWith('.svg')).toBe(true);
            expect(exportCheck.svgLen).toBeGreaterThan(500);
            expect(exportCheck.svgHasResolvedHeight).toBe(true);
            expect(exportCheck.pngName.endsWith('.png')).toBe(true);
            expect(exportCheck.pngType).toBe('image/png');
            expect(exportCheck.pngSize).toBeGreaterThan(1000);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 860, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
