import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_355_SCREENSHOTS === '1';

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

function buildIssue355Fixture() {
  const reproWidgetId = 'com.pulsehub.artifact.issue-355-repro';
  const collisionWidgetId = 'com.pulsehub.artifact.issue-355-collision';

  const canvases = [{ id: 'default', name: 'Issue 355 Free-Layout Autofit QA', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: reproWidgetId,
        name: '开发观察：画布语义分区框 (#353)',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 600, h: 480 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'issue-355-repro',
          sourceSessionId: 'observer-acp-13235466',
          version: 1,
          liveStatus: 'static',
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: collisionWidgetId,
        name: '自由布局防碰撞推挤与外框同步',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 580, h: 480 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'issue-355-collision',
          sourceSessionId: 'observer-acp-13235466',
          version: 1,
          liveStatus: 'static',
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
        widgetId: reproWidgetId,
        x: 28,
        y: 28,
        w: 600,
        h: 480,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: collisionWidgetId,
        x: 652,
        y: 28,
        w: 580,
        h: 480,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
  };

  const states = {
    [reproWidgetId]: {
      title: '开发观察：画布语义分区框 (#353)',
      subtitle: 'layout: "free" · 叶子自动撑高 + 省略 height 紧贴收口',
      badge: 'FREE AUTOFIT',
      badgeTone: 'success',
      surface: 'whiteboard',
      inkStyle: 'clean',
      blocks: [
        {
          type: 'sketch',
          id: 'sec-overview',
          title: '结构概览（原 h:48 溢出 + 340px 黑空洞复现用例）',
          width: 560,
          style: 'clean',
          layout: 'free',
          shapes: [
            {
              id: 'goal',
              kind: 'rect',
              x: 16,
              y: 16,
              w: 528,
              h: 56,
              label: '核心目标',
              text: '画布分区支持折叠、拖拽对齐与语义着色',
              color: 'blue',
              fill: true,
            },
            {
              id: 'branch',
              kind: 'rect',
              x: 16,
              y: 88,
              w: 250,
              h: 48,
              label: '分支与提交',
              text: 'feat/issue-353-canvas-zones\n已完成 ZoneRenderer + 单元测试回归',
              color: 'teal',
              fill: true,
            },
            {
              id: 'env-note',
              kind: 'rect',
              x: 282,
              y: 88,
              w: 254,
              h: 48,
              label: '运行态观察',
              text: '本地 Vite + Chrome 无头验收通过\n静止态维持 0 FPS / 0 控制台报错',
              color: 'green',
              fill: true,
            },
          ],
        },
        {
          type: 'checklist',
          id: 'overview-checklist',
          label: '交付验收核对清单',
          items: [
            {
              id: 'chk-1',
              label: 'branch / env-note 正文完整落在彩色边框内（0 像素溢出）',
              checked: true,
              meta: '已自动撑高',
              tone: 'success',
            },
            {
              id: 'chk-2',
              label: '画布底部紧贴内容收口，与下方 Checklist 紧凑衔接',
              checked: true,
              meta: '0 黑空洞',
              tone: 'success',
            },
          ],
        },
      ],
    },
    [collisionWidgetId]: {
      title: '自由布局防碰撞推挤与外框同步',
      subtitle: '上方撑高自动下推 + 外框同步包裹 + from->to 箭头贴合',
      badge: 'ZERO OVERLAP',
      badgeTone: 'accent',
      surface: 'whiteboard',
      inkStyle: 'clean',
      blocks: [
        {
          type: 'sketch',
          id: 'sec-collision',
          title: '外框同步 & 向下防碰撞顺移',
          width: 540,
          height: 460,
          style: 'clean',
          layout: 'free',
          shapes: [
            {
              id: 'outer-frame',
              kind: 'rect',
              x: 16,
              y: 16,
              w: 312,
              h: 164,
              label: '核心处理域（外框自动撑高）',
              color: 'gray',
              dashed: true,
            },
            {
              id: 'top-box',
              kind: 'rect',
              x: 32,
              y: 52,
              w: 280,
              h: 44,
              label: '步骤一：长文本自动撑高',
              text: '当自由布局内卡片文本折行超过原定 44px 高度时，自动撑高并按原始间距下推下方兄弟节点与外框外卡片。',
              color: 'blue',
              fill: true,
            },
            {
              id: 'bottom-box',
              kind: 'rect',
              x: 32,
              y: 112,
              w: 280,
              h: 52,
              label: '步骤二：自动顺移承接',
              text: '与上方保持 16px 视觉间距不被压盖',
              color: 'teal',
              fill: true,
            },
            {
              id: 'side-ellipse',
              kind: 'ellipse',
              x: 348,
              y: 52,
              w: 176,
              h: 48,
              label: '旁路节点',
              text: '无水平交集不受下推，自身椭圆高度自适应',
              color: 'violet',
              fill: true,
            },
            {
              id: 'outside-footer',
              kind: 'rect',
              x: 16,
              y: 200,
              w: 312,
              h: 44,
              text: '外框下方独立总结卡（同步下移 + 收缩多余高度）',
              color: 'green',
              fill: true,
            },
            {
              id: 'arr-inner',
              kind: 'arrow',
              from: 'top-box',
              to: 'bottom-box',
              color: 'teal',
            },
            {
              id: 'arr-outer',
              kind: 'arrow',
              from: 'outer-frame',
              to: 'outside-footer',
              color: 'green',
            },
          ],
        },
      ],
    },
  };

  return { reproWidgetId, collisionWidgetId, canvases, customWidgets, layoutsByCanvas, states };
}

describe('L3: Issue #355 Sketch Free-Layout Autofit, Collision Shift & Void Elimination Browser E2E', () => {
  browserIt(
    'autofits free-layout text inside borders, eliminates bottom dark void before Checklist, syncs SVG/PNG exports, and passes across obsidian & paper themes at 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue355Fixture();

            const seedAndLoadTheme = async (themeId: 'obsidian' | 'paper') => {
              await page.evalJson(`(() => {
                localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, ${JSON.stringify(themeId)});
                localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                  activeCanvasId: 'default',
                  locale: 'zh-CN',
                  themeId: ${JSON.stringify(themeId)},
                  developerMode: false
                }));
                localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
                localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
                localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
                localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 300 });
              await page.waitFor(
                `(() => {
                  const reproCard = document.querySelector('[data-widget-id="${fixture.reproWidgetId}"]');
                  const colCard = document.querySelector('[data-widget-id="${fixture.collisionWidgetId}"]');
                  const s1 = reproCard?.querySelector('[data-testid="schema-sketch"]');
                  const s2 = colCard?.querySelector('[data-testid="schema-sketch"]');
                  const chk = reproCard?.querySelector('.schema-checklist-block');
                  return document.documentElement.dataset.theme === ${JSON.stringify(themeId)}
                    && s1?.getAttribute('data-sketch-settled') === 'true'
                    && s2?.getAttribute('data-sketch-settled') === 'true'
                    && Boolean(chk);
                })()`,
                10_000,
              );
            };

            const inspectPage = async () =>
              page.evalJson<{
                theme: string | null;
                reproViewBoxW: number;
                reproViewBoxH: number;
                reproSettled: string | null;
                reproRunningAnims: number;
                reproOverflowTexts: string[];
                sketchToChecklistGapPx: number;
                branchBottomMarginPx: number;
                envNoteBottomMarginPx: number;
                colViewBoxH: number;
                colSettled: string | null;
                colRunningAnims: number;
                colOverflowTexts: string[];
                topBottomOverlap: boolean;
                frameContainsBottomBox: boolean;
                footerBelowFrame: boolean;
              }>(`(() => {
                const inspectCard = (widgetId) => {
                  const card = document.querySelector('[data-widget-id="' + widgetId + '"]');
                  const sketch = card?.querySelector('[data-testid="schema-sketch"]');
                  const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
                  const vb = svg?.getAttribute('viewBox')?.split(' ').map(Number) ?? [0, 0, 0, 0];
                  const anims = svg
                    ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                        typeof el.getAnimations === 'function'
                          ? el.getAnimations().filter((a) => a.playState === 'running')
                          : [],
                      )
                    : [];
                  const boxes = new Map();
                  const overflowTexts = [];
                  for (const g of Array.from(sketch?.querySelectorAll('[data-testid="schema-sketch-shape"]') ?? [])) {
                    const id = g.getAttribute('data-shape-id');
                    const kind = g.getAttribute('data-shape-kind');
                    const stroke = g.querySelector('.schema-sketch-stroke-path');
                    if (id && stroke && kind !== 'arrow' && kind !== 'line') {
                      const sb = stroke.getBBox();
                      boxes.set(id, { x: sb.x, y: sb.y, w: sb.width, h: sb.height });
                      for (const t of Array.from(g.querySelectorAll('text'))) {
                        const tb = t.getBBox();
                        if (
                          tb.x < sb.x - 1 ||
                          tb.y < sb.y - 1 ||
                          tb.x + tb.width > sb.x + sb.w + 1 ||
                          tb.y + tb.height > sb.y + sb.h + 1
                        ) {
                          overflowTexts.push(id + ':' + t.textContent);
                        }
                      }
                    }
                  }
                  return { card, sketch, svg, vb, anims: anims.length, boxes, overflowTexts };
                };

                const repro = inspectCard(${JSON.stringify(fixture.reproWidgetId)});
                const checklist = repro.card?.querySelector('.schema-checklist-block');
                const svgRect = repro.svg?.getBoundingClientRect();
                const checklistRect = checklist?.getBoundingClientRect();
                const sketchToChecklistGapPx =
                  svgRect && checklistRect ? Math.round(checklistRect.top - svgRect.bottom) : -999;

                const getLastTextBottom = (shapeId) => {
                  const g = repro.sketch?.querySelector('[data-shape-id="' + shapeId + '"]');
                  const textEl = g?.querySelector('.schema-sketch-text');
                  const tb = textEl?.getBBox();
                  const sb = repro.boxes.get(shapeId);
                  if (!tb || !sb) return -1;
                  return Number((sb.y + sb.h - (tb.y + tb.height)).toFixed(2));
                };

                const col = inspectCard(${JSON.stringify(fixture.collisionWidgetId)});
                const topBox = col.boxes.get('top-box');
                const bottomBox = col.boxes.get('bottom-box');
                const outerFrame = col.boxes.get('outer-frame');
                const footer = col.boxes.get('outside-footer');

                return {
                  theme: document.documentElement.dataset.theme ?? null,
                  reproViewBoxW: repro.vb[2] || 0,
                  reproViewBoxH: repro.vb[3] || 0,
                  reproSettled: repro.sketch?.getAttribute('data-sketch-settled') ?? null,
                  reproRunningAnims: repro.anims,
                  reproOverflowTexts: repro.overflowTexts,
                  sketchToChecklistGapPx,
                  branchBottomMarginPx: getLastTextBottom('branch'),
                  envNoteBottomMarginPx: getLastTextBottom('env-note'),
                  colViewBoxH: col.vb[3] || 0,
                  colSettled: col.sketch?.getAttribute('data-sketch-settled') ?? null,
                  colRunningAnims: col.anims,
                  colOverflowTexts: col.overflowTexts,
                  topBottomOverlap: Boolean(
                    topBox && bottomBox && topBox.y + topBox.h > bottomBox.y,
                  ),
                  frameContainsBottomBox: Boolean(
                    outerFrame &&
                      bottomBox &&
                      bottomBox.y >= outerFrame.y &&
                      bottomBox.y + bottomBox.h <= outerFrame.y + outerFrame.h,
                  ),
                  footerBelowFrame: Boolean(
                    outerFrame && footer && footer.y > outerFrame.y + outerFrame.h,
                  ),
                };
              })()`);

            // 1. Dark theme (obsidian) inspection + screenshot + SVG/PNG export check
            await seedAndLoadTheme('obsidian');
            const dark = await inspectPage();
            expect(dark.theme).toBe('obsidian');
            expect(dark.reproSettled).toBe('true');
            expect(dark.colSettled).toBe('true');
            expect(dark.reproRunningAnims).toBe(0);
            expect(dark.colRunningAnims).toBe(0);
            expect(dark.reproOverflowTexts).toEqual([]);
            expect(dark.colOverflowTexts).toEqual([]);
            expect(dark.reproViewBoxW).toBe(560);
            expect(dark.reproViewBoxH).toBeGreaterThanOrEqual(170);
            expect(dark.reproViewBoxH).toBeLessThanOrEqual(215);
            expect(dark.branchBottomMarginPx).toBeGreaterThanOrEqual(8);
            expect(dark.envNoteBottomMarginPx).toBeGreaterThanOrEqual(8);
            expect(dark.sketchToChecklistGapPx).toBeGreaterThanOrEqual(0);
            expect(dark.sketchToChecklistGapPx).toBeLessThanOrEqual(56);
            expect(dark.topBottomOverlap).toBe(false);
            expect(dark.frameContainsBottomBox).toBe(true);
            expect(dark.footerBelowFrame).toBe(true);
            expect(dark.colViewBoxH).toBeLessThan(420);

            await maybeCaptureScreenshot(page.cdp, 'issue-355-free-autofit-dark.png');

            // Verify SVG and PNG export dimensions match tightened viewBoxH
            const exportCheck = await page.evalJson<{
              svgName: string;
              svgHasTightViewBox: boolean;
              svgHasTightHeightAttr: boolean;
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
                const card = document.querySelector('[data-widget-id="${fixture.reproWidgetId}"]');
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
                svgHasTightViewBox: svgText.includes('viewBox="0 0 560 ${dark.reproViewBoxH}"'),
                svgHasTightHeightAttr: svgText.includes('height="${dark.reproViewBoxH}"'),
                pngName: pngItem?.name ?? '',
                pngType: pngItem?.blob?.type ?? '',
                pngSize: pngItem?.blob?.size ?? 0,
              };
            })()`);

            expect(exportCheck.svgName.endsWith('.svg')).toBe(true);
            expect(exportCheck.svgHasTightViewBox).toBe(true);
            expect(exportCheck.svgHasTightHeightAttr).toBe(true);
            expect(exportCheck.pngName.endsWith('.png')).toBe(true);
            expect(exportCheck.pngType).toBe('image/png');
            expect(exportCheck.pngSize).toBeGreaterThan(1000);

            // 2. Paper light theme inspection + screenshot
            await seedAndLoadTheme('paper');
            const paper = await inspectPage();
            expect(paper.theme).toBe('paper');
            expect(paper.reproSettled).toBe('true');
            expect(paper.colSettled).toBe('true');
            expect(paper.reproRunningAnims).toBe(0);
            expect(paper.colRunningAnims).toBe(0);
            expect(paper.reproOverflowTexts).toEqual([]);
            expect(paper.colOverflowTexts).toEqual([]);
            expect(paper.reproViewBoxH).toBe(dark.reproViewBoxH);
            expect(paper.sketchToChecklistGapPx).toBeLessThanOrEqual(56);
            expect(paper.topBottomOverlap).toBe(false);
            expect(paper.frameContainsBottomBox).toBe(true);
            expect(paper.footerBelowFrame).toBe(true);

            await maybeCaptureScreenshot(page.cdp, 'issue-355-free-autofit-paper.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
