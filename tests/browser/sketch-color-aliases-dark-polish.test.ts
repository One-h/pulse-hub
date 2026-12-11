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

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_346_SCREENSHOTS === '1';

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

function buildIssue346Fixture() {
  const widgetId = 'com.pulsehub.artifact.whiteboard-346';
  const artifactId = 'whiteboard-346';

  const sketchBlock = {
    id: 'sketch-main',
    type: 'sketch',
    title: 'Issue #346 语义色映射与暗色层级验收白板',
    subtitle: '含 default 无 fill 框 + info/success/warning/danger/#8b5cf6 + label+text 组合框 + ellipse',
    layout: 'stack',
    width: 620,
    style: 'clean',
    shapes: [
      {
        id: 'grp-overview',
        kind: 'rect',
        label: '分组一：语义色别名与暗色默认层级',
        color: 'muted',
        dashed: true,
      },
      {
        id: 'plain-default-box',
        kind: 'rect',
        group: 'grp-overview',
        columns: 2,
        label: 'Default 默认卡片',
        text: '未传 fill 时呈现微底色，边框柔和不刺眼，正文左对齐紧凑排列。',
        color: 'default',
      },
      {
        id: 'alias-info-box',
        kind: 'rect',
        group: 'grp-overview',
        columns: 2,
        label: 'Info 语义映射',
        text: '传入 color: "info" 自动映射为 blue 语义描边与柔和标题。',
        color: 'info',
      },
      {
        id: 'alias-warning-box',
        kind: 'rect',
        group: 'grp-overview',
        columns: 2,
        label: 'Warning 告警块',
        text: 'color: "warning" 映射为 orange，fill: true 呈现饱满淡底色。',
        color: 'warning',
        fill: true,
      },
      {
        id: 'alias-danger-box',
        kind: 'rect',
        group: 'grp-overview',
        columns: 2,
        label: 'Danger 风险块',
        text: 'color: "danger" 映射为 red，清晰区分错误与正常项。',
        color: 'danger',
        fill: true,
      },
      {
        id: 'hex-violet-box',
        kind: 'rect',
        label: 'Hex #8b5cf6 映射为 violet',
        text: '传入标准十六进制 #8b5cf6 自动按 HSL 映射至 violet，且不漂浮居中。',
        color: '#8b5cf6',
        fill: true,
      },
      {
        id: 'text-only-centered',
        kind: 'rect',
        columns: 2,
        text: '无 label 纯正文矩形\n保持水平垂直居中',
        color: 'success',
        fill: true,
      },
      {
        id: 'focus-ellipse',
        kind: 'ellipse',
        columns: 2,
        label: '最终结论',
        text: 'ellipse 保持居中高亮\n0 FPS 静止',
        color: 'success',
        fill: true,
      },
      {
        id: 'arr-flow',
        kind: 'arrow',
        from: 'hex-violet-box',
        to: 'focus-ellipse',
        label: '验收闭环',
        color: 'teal',
      },
    ],
  };

  const state = {
    title: 'Sketch 暗色层级与语义色回归白板',
    subtitle: 'Obsidian 暗色 / Paper 亮色双主题实测',
    badge: '已优化',
    badgeTone: 'success',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [sketchBlock],
  };

  return {
    widgetId,
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'Sketch 暗色层级与语义色回归白板',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 680, h: 660 },
          topics: [],
          sources: [],
          resolvers: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          notificationPresets: [],
          allowAiRead: true,
          defaultPinned: false,
          artifact: {
            kind: 'rich',
            sourceSessionId: 'acp-346',
            artifactId,
            version: 1,
            liveStatus: 'static',
          },
        },
        logicJs: 'export function onEvent() { return {}; }',
        viewJs: 'export function render() { return false; }',
        viewHtml: null,
      },
    ],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId,
          x: 64,
          y: 44,
          w: 680,
          h: 660,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: state,
    },
  };
}

describe('L3: Issue #346 Sketch Color Aliases, Dark Hierarchy & Label+Text Alignment Browser E2E', () => {
  browserIt(
    'renders mapped semantic/hex colors, soft dark borders with card micro-tint, compact left-aligned label+text, 0 console errors, and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue346Fixture();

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
              await page.reload({ waitAfterLoadMs: 950 });
              await sleep(850);
            };

            const inspectSketch = async () =>
              page.evalJson<{
                theme: string | null;
                colors: Record<string, string | null>;
                fillModes: Record<string, string | null>;
                defaultStroke: string;
                defaultLabelFill: string;
                defaultTextFill: string;
                defaultCardFill: string;
                groupFillPathCount: number;
                infoStroke: string;
                hexVioletFill: string;
                defaultComboLabelAnchor: string | null;
                defaultComboTextAnchor: string | null;
                defaultComboLabelTextGap: number;
                textOnlyAnchor: string | null;
                ellipseLabelAnchor: string | null;
                ellipseTextAnchor: string | null;
                settled: string | null;
                runningAnimations: number;
              }>(`(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
                const sketch = card?.querySelector('[data-testid="schema-sketch"]');
                const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
                const byId = (id) => sketch?.querySelector('[data-shape-id="' + id + '"]');

                const ids = [
                  'grp-overview',
                  'plain-default-box',
                  'alias-info-box',
                  'alias-warning-box',
                  'alias-danger-box',
                  'hex-violet-box',
                  'text-only-centered',
                  'focus-ellipse',
                  'arr-flow',
                ];
                const colors = {};
                const fillModes = {};
                for (const id of ids) {
                  const el = byId(id);
                  colors[id] = el?.getAttribute('data-shape-color') ?? null;
                  fillModes[id] = el?.getAttribute('data-shape-fill-mode') ?? null;
                }

                const defBox = byId('plain-default-box');
                const defStrokeEl = defBox?.querySelector('.schema-sketch-stroke-path');
                const defLabelEl = defBox?.querySelector('.schema-sketch-label');
                const defTextEl = defBox?.querySelector('.schema-sketch-text');
                const defFillEl = defBox?.querySelector('.schema-sketch-fill-path');

                const grpBox = byId('grp-overview');
                const infoStrokeEl = byId('alias-info-box')?.querySelector('.schema-sketch-stroke-path');
                const violetFillEl = byId('hex-violet-box')?.querySelector('.schema-sketch-fill-path');

                const defLabelRect = defLabelEl?.getBBox();
                const defTextRect = defTextEl?.getBBox();

                const textOnlyEl = byId('text-only-centered')?.querySelector('.schema-sketch-text');
                const ellLabelEl = byId('focus-ellipse')?.querySelector('.schema-sketch-label');
                const ellTextEl = byId('focus-ellipse')?.querySelector('.schema-sketch-text');

                const anims = svg
                  ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                      typeof el.getAnimations === 'function'
                        ? el.getAnimations().filter((a) => a.playState === 'running')
                        : [],
                    )
                  : [];

                return {
                  theme: document.documentElement.dataset.theme ?? null,
                  colors,
                  fillModes,
                  defaultStroke: defStrokeEl ? getComputedStyle(defStrokeEl).stroke : '',
                  defaultLabelFill: defLabelEl ? getComputedStyle(defLabelEl).fill : '',
                  defaultTextFill: defTextEl ? getComputedStyle(defTextEl).fill : '',
                  defaultCardFill: defFillEl ? getComputedStyle(defFillEl).fill : '',
                  groupFillPathCount: grpBox ? grpBox.querySelectorAll('.schema-sketch-fill-path').length : -1,
                  infoStroke: infoStrokeEl ? getComputedStyle(infoStrokeEl).stroke : '',
                  hexVioletFill: violetFillEl ? getComputedStyle(violetFillEl).fill : '',
                  defaultComboLabelAnchor: defLabelEl?.getAttribute('text-anchor') ?? null,
                  defaultComboTextAnchor: defTextEl?.getAttribute('text-anchor') ?? null,
                  defaultComboLabelTextGap:
                    defLabelRect && defTextRect
                      ? Number((defTextRect.y - (defLabelRect.y + defLabelRect.height)).toFixed(2))
                      : -999,
                  textOnlyAnchor: textOnlyEl?.getAttribute('text-anchor') ?? null,
                  ellipseLabelAnchor: ellLabelEl?.getAttribute('text-anchor') ?? null,
                  ellipseTextAnchor: ellTextEl?.getAttribute('text-anchor') ?? null,
                  settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                  runningAnimations: anims.length,
                };
              })()`);

            // 1. Dark Obsidian theme
            await seedAndLoadTheme('obsidian');
            const dark = await inspectSketch();
            expect(dark.theme).toBe('obsidian');
            expect(dark.colors['grp-overview']).toBe('gray');
            expect(dark.colors['plain-default-box']).toBe('default');
            expect(dark.colors['alias-info-box']).toBe('blue');
            expect(dark.colors['alias-warning-box']).toBe('orange');
            expect(dark.colors['alias-danger-box']).toBe('red');
            expect(dark.colors['hex-violet-box']).toBe('violet');
            expect(dark.colors['text-only-centered']).toBe('green');
            expect(dark.colors['focus-ellipse']).toBe('green');

            expect(dark.fillModes['grp-overview']).toBe('none');
            expect(dark.groupFillPathCount).toBe(0);
            expect(dark.fillModes['plain-default-box']).toBe('tint');
            expect(dark.fillModes['alias-info-box']).toBe('tint');
            expect(dark.fillModes['alias-warning-box']).toBe('solid');
            expect(dark.fillModes['hex-violet-box']).toBe('solid');

            // Soft neutral border (NOT harsh rgb(229, 231, 235)), crisp label, softer body, subtle card tint
            expect(dark.defaultStroke).not.toBe('rgb(229, 231, 235)');
            expect(dark.defaultStroke).toContain('0.42');
            expect(dark.defaultLabelFill).toBe('rgb(226, 232, 240)');
            expect(dark.defaultTextFill).toContain('0.88');
            expect(dark.defaultCardFill).toContain('0.03');

            // Colored semantic stroke & solid semantic fill
            expect(dark.infoStroke).toBe('rgb(96, 165, 250)');
            expect(dark.hexVioletFill).toContain('167, 139, 250');

            // Left-aligned compact label+text vs centered single-text & ellipse
            expect(dark.defaultComboLabelAnchor).toBe('start');
            expect(dark.defaultComboTextAnchor).toBe('start');
            expect(dark.defaultComboLabelTextGap).toBeGreaterThanOrEqual(0);
            expect(dark.defaultComboLabelTextGap).toBeLessThanOrEqual(14);
            expect(dark.textOnlyAnchor).toBe('middle');
            expect(dark.ellipseLabelAnchor).toBe('middle');
            expect(dark.ellipseTextAnchor).toBe('middle');

            expect(dark.settled).toBe('true');
            expect(dark.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-346-dark-whiteboard.png');

            // 2. Light Paper theme
            await seedAndLoadTheme('paper');
            const light = await inspectSketch();
            expect(light.theme).toBe('paper');
            expect(light.defaultLabelFill).toBe('rgb(15, 23, 42)');
            expect(light.defaultTextFill).toBe('rgb(24, 24, 27)');
            expect(light.defaultCardFill).toMatch(/^rgba\(15, 23, 42, 0\.02/);
            expect(light.infoStroke).toBe('rgb(37, 99, 235)');
            expect(light.settled).toBe('true');
            expect(light.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-346-paper-whiteboard.png');
          },
          { viewport: { width: 1280, height: 860 } },
        );
      });
    },
    60_000,
  );
});
