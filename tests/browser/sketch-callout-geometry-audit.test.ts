import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_331_SCREENSHOTS === '1';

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

function buildIssue331Fixture() {
  const reproWidgetId = 'com.pulsehub.artifact.issue-331-repro';
  const boardWidgetId = 'com.pulsehub.artifact.issue-331-board';

  const canvases = [{ id: 'default', name: 'Issue 331 Audit', sortOrder: 0 }];
  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: reproWidgetId,
        name: '异常复现白板与 Callout',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 600, h: 520 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'issue-331-repro',
          version: 1,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: boardWidgetId,
        name: '规范彩色结论白板',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 580, h: 520 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'issue-331-board',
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
        widgetId: reproWidgetId,
        x: 24,
        y: 24,
        w: 600,
        h: 520,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: boardWidgetId,
        x: 644,
        y: 24,
        w: 580,
        h: 520,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
  };

  const states = {
    [reproWidgetId]: {
      title: '观察者复现用例（零截断 + 居中 + 别名）',
      subtitle: '仅传 label 缺 w/h + 传 content 的 Callout',
      badge: 'REPRO OK',
      badgeTone: 'success',
      blocks: [
        {
          type: 'callout',
          title: '核心结论（content 别名兼容）',
          content: '移除 wrappedLabel[0] 单行截断，椭圆内收 0.7x 居中，缺省宽高智能兜底不叠压。',
          tone: 'success',
        },
        {
          type: 'sketch',
          id: 'repro-sketch-331',
          title: '异常输入复现白板',
          width: 580,
          height: 310,
          style: 'clean',
          shapes: [
            {
              id: 'leaf-label-rect',
              kind: 'rect',
              x: 16,
              y: 16,
              label: '实例：acp-db5436e1 已排查文件：• sketchLayout.ts • sketch.rs 结论：完整折行无截断',
              color: 'blue',
              fill: true,
            },
            {
              id: 'leaf-label-ellipse',
              kind: 'ellipse',
              x: 318,
              y: 16,
              label: '椭圆内收 0.7x 垂直水平居中，绝不漂出顶边',
              color: 'green',
              fill: true,
            },
            {
              id: 'alias-rect',
              kind: 'rect',
              x: 16,
              y: 184,
              width: 260,
              height: 98,
              content: '支持 width / height / content 字段别名归一化',
              color: 'teal',
              fill: true,
            },
            {
              id: 'arr-1',
              kind: 'arrow',
              from: 'leaf-label-rect',
              to: 'leaf-label-ellipse',
              label: '自愈',
              color: 'orange',
            },
          ],
        },
      ],
    },
    [boardWidgetId]: {
      title: '规范工程结论白板',
      subtitle: 'Show substance, not activity · 色彩克制',
      badge: 'AUDITED',
      badgeTone: 'accent',
      blocks: [
        {
          type: 'sketch',
          id: 'clean-board-331',
          title: 'Issue #331 修复架构图解',
          width: 560,
          height: 340,
          style: 'clean',
          shapes: [
            {
              id: 'grp-fe',
              kind: 'rect',
              x: 16,
              y: 16,
              w: 256,
              h: 204,
              label: '前端渲染与兜底',
              dashed: true,
            },
            {
              id: 'fe-1',
              kind: 'rect',
              x: 28,
              y: 52,
              w: 232,
              h: 66,
              text: '闭图形 label 完整折行\n椭圆 0.7x 内收居中',
              color: 'blue',
              fill: true,
            },
            {
              id: 'fe-2',
              kind: 'rect',
              x: 28,
              y: 132,
              w: 232,
              h: 70,
              text: '缺省 w/h 智能计算\ncallout 兼容 content/body',
              color: 'teal',
              fill: true,
            },
            {
              id: 'grp-be',
              kind: 'rect',
              x: 292,
              y: 16,
              w: 252,
              h: 204,
              label: '服务端自愈闭环',
              dashed: true,
            },
            {
              id: 'be-1',
              kind: 'ellipse',
              x: 314,
              y: 56,
              w: 208,
              h: 92,
              text: 'layoutWarnings\n非阻塞几何体检',
              color: 'green',
              fill: true,
            },
            {
              id: 'be-2',
              kind: 'rect',
              x: 310,
              y: 162,
              w: 216,
              h: 44,
              text: '1 行字段卡 + 禁流水账',
            },
            {
              id: 'flow-link',
              kind: 'arrow',
              from: 'fe-1',
              to: 'be-1',
              label: '契约同步',
              color: 'green',
            },
            {
              id: 'summary-note',
              kind: 'text',
              x: 20,
              y: 244,
              w: 520,
              text: '验收结论：主结构使用默认墨色，仅在关键节点与结论处使用语义色，入场后保持 0 FPS 静止。',
            },
          ],
        },
      ],
    },
  };

  return { canvases, customWidgets, layoutsByCanvas, states, reproWidgetId, boardWidgetId };
}

describe('L3: Issue #331 Sketch Geometry Audit & Callout Alias Browser E2E', () => {
  browserIt(
    'renders repro label-only/auto-sized/ellipse shapes and content-alias callout with zero truncation, zero overlap, zero console errors, and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue331Fixture();

            const loadTheme = async (themeId: 'obsidian' | 'paper') => {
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
              await page.reload({ waitAfterLoadMs: 950 });
              await sleep(850);
            };

            await loadTheme('obsidian');

            const audit = await page.evalJson<{
              calloutDetailText: string;
              rectLines: number;
              rectFullText: string;
              ellipseLines: number;
              ellipseFullText: string;
              ellipseInsideTop: boolean;
              shapesNoOverlap: boolean;
              aliasText: string;
              settled: string | null;
              runningAnimations: number;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.reproWidgetId}"]');
              const calloutDetail = card?.querySelector('[data-testid="schema-callout-detail"]');
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');

              const rectShape = sketch?.querySelector('[data-shape-id="leaf-label-rect"]');
              const rectTspans = Array.from(rectShape?.querySelectorAll('.schema-sketch-text tspan') ?? []);

              const ellShape = sketch?.querySelector('[data-shape-id="leaf-label-ellipse"]');
              const ellTspans = Array.from(ellShape?.querySelectorAll('.schema-sketch-text tspan') ?? []);
              const ellStrokeRect = ellShape?.querySelector('.schema-sketch-stroke-path')?.getBBox();
              const ellTextBox = ellShape?.querySelector('.schema-sketch-text')?.getBBox();

              const aliasShape = sketch?.querySelector('[data-shape-id="alias-rect"]');
              const rectBox = rectShape?.querySelector('.schema-sketch-stroke-path')?.getBBox();
              const shapesNoOverlap = Boolean(
                rectBox &&
                ellStrokeRect &&
                (rectBox.x + rectBox.width < ellStrokeRect.x)
              );

              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];

              return {
                calloutDetailText: calloutDetail?.textContent ?? '',
                rectLines: rectTspans.length,
                rectFullText: rectTspans.map((t) => t.textContent ?? '').join(''),
                ellipseLines: ellTspans.length,
                ellipseFullText: ellTspans.map((t) => t.textContent ?? '').join(''),
                ellipseInsideTop: Boolean(
                  ellStrokeRect &&
                  ellTextBox &&
                  ellTextBox.y >= ellStrokeRect.y + 4 &&
                  ellTextBox.y + ellTextBox.height <= ellStrokeRect.y + ellStrokeRect.height
                ),
                shapesNoOverlap,
                aliasText: aliasShape?.textContent ?? '',
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                runningAnimations: anims.length,
              };
            })()`);

            expect(audit.calloutDetailText).toContain('移除 wrappedLabel[0] 单行截断');
            expect(audit.rectLines).toBeGreaterThan(1);
            expect(audit.rectFullText).toContain('完整折行无截断');
            expect(audit.ellipseLines).toBeGreaterThan(1);
            expect(audit.ellipseFullText).toContain('绝不漂出顶边');
            expect(audit.ellipseInsideTop).toBe(true);
            expect(audit.shapesNoOverlap).toBe(true);
            expect(audit.aliasText).toContain('width / height / content');
            expect(audit.settled).toBe('true');
            expect(audit.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-331-dark-audit.png');

            await loadTheme('paper');
            await maybeCaptureScreenshot(page.cdp, 'issue-331-light-audit.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 760, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
