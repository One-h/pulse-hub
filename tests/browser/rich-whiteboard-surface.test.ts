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

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_338_SCREENSHOTS === '1';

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

function buildIssue338Fixture() {
  const widgetId = 'com.pulsehub.artifact.whiteboard-338';
  const artifactId = 'whiteboard-338';

  const step1Shapes = [
    {
      id: 'grp-triage',
      kind: 'rect',
      label: '阶段一：初步排查',
      color: 'blue',
      dashed: true,
    },
    {
      id: 'misread',
      kind: 'rect',
      group: 'grp-triage',
      text: '初始假设：资产链接缺少协议校验',
      color: 'orange',
      fill: true,
    },
  ];

  const step2Shapes = [
    {
      id: 'grp-triage',
      kind: 'rect',
      label: '阶段一：初步排查',
      color: 'blue',
      dashed: true,
    },
    {
      id: 'misread',
      kind: 'rect',
      group: 'grp-triage',
      text: '旧误解：仅缺协议校验（已推翻）',
      color: 'gray',
      dashed: true,
    },
    {
      id: 'cmp-old',
      kind: 'rect',
      columns: 2,
      text: '原误判：误删前缀导致资源 404',
      color: 'red',
      fill: true,
    },
    {
      id: 'cmp-new',
      kind: 'rect',
      columns: 2,
      text: '修正结论：保留托管 URL 仅改写路径',
      color: 'green',
      fill: true,
    },
    {
      id: 'arr-fix',
      kind: 'arrow',
      from: 'misread',
      to: 'cmp-new',
      label: '纠偏',
      color: 'green',
    },
  ];

  const step3Shapes = [
    ...step2Shapes,
    {
      id: 'grp-verify',
      kind: 'rect',
      label: '阶段三：最终结论与回归',
      color: 'teal',
      dashed: true,
    },
    {
      id: 'final-ellipse',
      kind: 'ellipse',
      group: 'grp-verify',
      text: '核心结论：单白板原地续画闭环通过',
      color: 'green',
      fill: true,
      size: 13,
    },
    {
      id: 'arr-final',
      kind: 'arrow',
      from: 'cmp-new',
      to: 'final-ellipse',
      label: '收敛',
      color: 'teal',
    },
  ];

  const fadedOldCallout = {
    id: 'blk-old-bg',
    type: 'callout',
    tone: 'muted',
    faded: true,
    title: '早期排查背景（已弱化）',
    detail: '上一轮旧假设已沉淀为背景，下方展示纠偏对比与最终结论。',
  };

  const makeKpiRow = (phase: string, statusText: string, tone: string) => ({
    id: 'blk-kpi-row',
    type: 'row',
    gap: 'sm',
    children: [
      { id: 'kpi-phase', type: 'kpi', label: '推演阶段', value: phase, tone: 'accent' },
      { id: 'kpi-status', type: 'kpi', label: '当前结论', value: statusText, tone },
    ],
  });

  const makeSketch = (shapes: unknown[]) => ({
    id: 'sketch-main',
    type: 'sketch',
    title: '语义纠偏与路径演进白板',
    layout: 'stack',
    width: 600,
    style: 'clean',
    shapes,
  });

  const checklistBlock = {
    id: 'blk-checklist',
    type: 'checklist',
    label: '交付核对清单',
    items: [
      { id: 'c1', label: '同一 sketch 原地增量合并（0 重复白板）', checked: true, meta: '已验证', tone: 'success' },
      { id: 'c2', label: '整卡连续点阵白板（暗色 + Paper 亮色适配）', checked: true, meta: '0 FPS', tone: 'success' },
    ],
  };

  const conclusionCallout = {
    id: 'blk-conclusion',
    type: 'callout',
    tone: 'success',
    title: '白板混排验收结论',
    detail: '指标、矢量白板、清单与结论卡共享统一笔触与 10 色语义体系。',
  };

  const step1State = {
    title: 'Asset 语义纠偏白板',
    subtitle: '单白板原地续画 · 统一白板表面模式',
    badge: '演进中',
    badgeTone: 'accent',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [makeKpiRow('Step 1 / 3', '初步假设', 'warning'), makeSketch(step1Shapes), fadedOldCallout],
  };

  const step2State = {
    title: 'Asset 语义纠偏白板',
    subtitle: '单白板原地续画 · 统一白板表面模式',
    badge: '纠偏对比',
    badgeTone: 'accent',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [makeKpiRow('Step 2 / 3', '根因定位', 'accent'), makeSketch(step2Shapes), fadedOldCallout],
  };

  const step3State = {
    title: 'Asset 语义纠偏白板',
    subtitle: '单白板原地续画 · 统一白板表面模式',
    badge: '已闭环',
    badgeTone: 'success',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [
      makeKpiRow('Step 3 / 3', '验证通过', 'success'),
      makeSketch(step3Shapes),
      fadedOldCallout,
      checklistBlock,
      conclusionCallout,
    ],
  };

  const canvases = [{ id: 'default', name: '默认画布', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: 'Asset 语义纠偏白板',
        version: '0.3.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 660, h: 720 },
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
          sourceSessionId: 'acp-main-338',
          artifactId,
          version: 3,
          liveStatus: 'static',
        },
      },
      logicJs: 'export function onEvent() { return {}; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
  ];

  const layoutsByCanvas = {
    default: [
      {
        canvasId: 'default',
        widgetId,
        x: 72,
        y: 52,
        w: 660,
        h: 720,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
    ],
  };

  const states = {
    [widgetId]: step3State,
  };

  const richHistory = {
    [artifactId]: {
      artifactId,
      widgetId,
      steps: [
        {
          seq: 1,
          ts: 1000,
          note: 'Step 1: 建立初始假设白板',
          addedBlockIds: ['blk-kpi-row', 'sketch-main', 'blk-old-bg'],
          addedShapeIds: ['grp-triage', 'misread'],
          state: step1State,
        },
        {
          seq: 2,
          ts: 2000,
          note: 'Step 2: 标灰旧假设并追加左右纠偏对比',
          addedBlockIds: ['blk-kpi-row', 'sketch-main'],
          addedShapeIds: ['misread', 'cmp-old', 'cmp-new', 'arr-fix'],
          state: step2State,
        },
        {
          seq: 3,
          ts: 3000,
          note: 'Step 3: 椭圆高亮结论并混排清单与总结',
          addedBlockIds: ['blk-kpi-row', 'sketch-main', 'blk-checklist', 'blk-conclusion'],
          addedShapeIds: ['grp-verify', 'final-ellipse', 'arr-final'],
          state: step3State,
        },
      ],
    },
  };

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

describe('L3: Issue #338 Rich Unified Whiteboard Surface & In-Place Sketch Evolution E2E', () => {
  browserIt(
    'renders unified dot-matrix whiteboard across dark and paper themes, syncs clean/hand ink, supports export & replay, and stays 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue338Fixture();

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
                localStorage.setItem(${JSON.stringify(PREVIEW_RICH_HISTORY_KEY)}, ${JSON.stringify(JSON.stringify(fixture.richHistory))});
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 950 });
              await sleep(850);
            };

            const inspectWhiteboard = async () =>
              page.evalJson<{
                theme: string | null;
                richSurface: string | null;
                cardSurface: string | null;
                inkStyle: string | null;
                cardBgImage: string;
                cardBgColor: string;
                sketchBorderWidth: string;
                sketchBgColor: string;
                stageBorderWidth: string;
                stageBgColor: string;
                dotBgRectCount: number;
                inkToggleCount: number;
                styleCleanBtnCount: number;
                floatingToolbarOpacity: string;
                fadedAttr: string | null;
                fadedOpacity: number;
                shapeCount: number;
                settled: string | null;
                runningAnimations: number;
                leafOverlapCount: number;
                clippedTexts: string[];
                titleColor: string;
                cleanStrokeD: string;
              }>(`(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
                const richRoot = card?.querySelector('[data-testid="rich-artifact-view"]');
                const schemaCard = card?.querySelector('.schema-card');
                const sketch = card?.querySelector('[data-testid="schema-sketch"]');
                const stage = sketch?.querySelector('[data-testid="schema-sketch-stage"]');
                const toolbar = sketch?.querySelector('.schema-sketch-toolbar');
                const fadedEl = card?.querySelector('[data-block-faded="true"]');
                const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');

                const cardCs = schemaCard ? getComputedStyle(schemaCard) : null;
                const sketchCs = sketch ? getComputedStyle(sketch) : null;
                const stageCs = stage ? getComputedStyle(stage) : null;
                const toolbarCs = toolbar ? getComputedStyle(toolbar) : null;
                const fadedCs = fadedEl ? getComputedStyle(fadedEl) : null;
                const titleEl = card?.querySelector('.schema-card-title');
                const titleCs = titleEl ? getComputedStyle(titleEl) : null;

                const leafBoxes = [];
                const clippedTexts = [];
                if (svg) {
                  const shapes = Array.from(svg.querySelectorAll('[data-testid="schema-sketch-shape"]'));
                  for (const sh of shapes) {
                    const id = sh.getAttribute('data-shape-id') || '';
                    const kind = sh.getAttribute('data-shape-kind') || '';
                    if (kind === 'arrow' || kind === 'line' || kind === 'curve' || id.startsWith('grp-')) continue;
                    const strokePath = sh.querySelector('.schema-sketch-stroke-path');
                    if (strokePath && typeof strokePath.getBBox === 'function') {
                      const b = strokePath.getBBox();
                      leafBoxes.push({ id, x: b.x, y: b.y, w: b.width, h: b.height });
                      const textEl = sh.querySelector('.schema-sketch-text');
                      if (textEl && typeof textEl.getBBox === 'function') {
                        const tb = textEl.getBBox();
                        if (
                          tb.x < b.x - 2 ||
                          tb.y < b.y - 2 ||
                          tb.x + tb.width > b.x + b.width + 2 ||
                          tb.y + tb.height > b.y + b.height + 2
                        ) {
                          clippedTexts.push(id);
                        }
                      }
                    }
                  }
                }
                let leafOverlapCount = 0;
                for (let i = 0; i < leafBoxes.length; i += 1) {
                  for (let j = i + 1; j < leafBoxes.length; j += 1) {
                    const a = leafBoxes[i];
                    const b = leafBoxes[j];
                    const overlap =
                      a.x < b.x + b.w - 2 &&
                      a.x + a.w > b.x + 2 &&
                      a.y < b.y + b.h - 2 &&
                      a.y + a.h > b.y + 2;
                    if (overlap) leafOverlapCount += 1;
                  }
                }

                const anims = svg
                  ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                      typeof el.getAnimations === 'function'
                        ? el.getAnimations().filter((a) => a.playState === 'running')
                        : [],
                    )
                  : [];

                const firstStroke = sketch?.querySelector('[data-shape-id="cmp-new"] .schema-sketch-stroke-path');

                return {
                  theme: document.documentElement.dataset.theme ?? null,
                  richSurface: richRoot?.getAttribute('data-rich-surface') ?? null,
                  cardSurface: schemaCard?.getAttribute('data-rich-surface') ?? null,
                  inkStyle: schemaCard?.getAttribute('data-rich-ink-style') ?? null,
                  cardBgImage: cardCs?.backgroundImage ?? '',
                  cardBgColor: cardCs?.backgroundColor ?? '',
                  sketchBorderWidth: sketchCs?.borderTopWidth ?? '',
                  sketchBgColor: sketchCs?.backgroundColor ?? '',
                  stageBorderWidth: stageCs?.borderTopWidth ?? '',
                  stageBgColor: stageCs?.backgroundColor ?? '',
                  dotBgRectCount: svg ? svg.querySelectorAll('.schema-sketch-dot-bg-rect').length : -1,
                  inkToggleCount: card ? card.querySelectorAll('[data-testid="whiteboard-ink-toggle"]').length : 0,
                  styleCleanBtnCount: card ? card.querySelectorAll('[data-testid="sketch-style-clean-btn"]').length : 0,
                  floatingToolbarOpacity: toolbarCs?.opacity ?? '',
                  fadedAttr: fadedEl?.getAttribute('data-block-faded') ?? null,
                  fadedOpacity: fadedCs ? Number.parseFloat(fadedCs.opacity) : 1,
                  shapeCount: sketch ? sketch.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0,
                  settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                  runningAnimations: anims.length,
                  leafOverlapCount,
                  clippedTexts,
                  titleColor: titleCs?.color ?? '',
                  cleanStrokeD: firstStroke?.getAttribute('d') ?? '',
                };
              })()`);

            // 1. Dark theme (obsidian) clean mode
            await seedAndLoadTheme('obsidian');
            const darkClean = await inspectWhiteboard();

            expect(darkClean.theme).toBe('obsidian');
            expect(darkClean.richSurface).toBe('whiteboard');
            expect(darkClean.cardSurface).toBe('whiteboard');
            expect(darkClean.inkStyle).toBe('clean');
            expect(darkClean.cardBgImage).toContain('radial-gradient');
            expect(darkClean.sketchBorderWidth).toBe('0px');
            expect(darkClean.sketchBgColor).toBe('rgba(0, 0, 0, 0)');
            expect(darkClean.stageBorderWidth).toBe('0px');
            expect(darkClean.stageBgColor).toBe('rgba(0, 0, 0, 0)');
            expect(darkClean.dotBgRectCount).toBe(0);
            expect(darkClean.inkToggleCount).toBe(1);
            expect(darkClean.styleCleanBtnCount).toBe(1);
            expect(darkClean.floatingToolbarOpacity).toBe('0');
            expect(darkClean.fadedAttr).toBe('true');
            expect(darkClean.fadedOpacity).toBeLessThan(0.7);
            expect(darkClean.shapeCount).toBe(8);
            expect(darkClean.settled).toBe('true');
            expect(darkClean.runningAnimations).toBe(0);
            expect(darkClean.leafOverlapCount).toBe(0);
            expect(darkClean.clippedTexts).toEqual([]);

            await maybeCaptureScreenshot(page.cdp, 'issue-338-dark-clean.png');

            // 2. Toggle Clean -> Hand globally on dark theme
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="sketch-style-hand-btn"]')?.click();
              return true;
            })()`);
            await sleep(160);
            const darkHand = await inspectWhiteboard();
            expect(darkHand.inkStyle).toBe('hand');
            expect(darkHand.cleanStrokeD).not.toBe(darkClean.cleanStrokeD);
            expect(darkHand.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-338-dark-hand.png');

            // 3. Hover-only SVG and PNG exports on whiteboard sketch block
            const exportRes = await page.evalJson<{
              svgName: string;
              svgLen: number;
              svgHasDotPattern: boolean;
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
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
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
                svgHasDotPattern: svgText.includes('ph-sketch-dots-'),
                pngName: pngItem?.name ?? '',
                pngType: pngItem?.blob?.type ?? '',
                pngSize: pngItem?.blob?.size ?? 0,
              };
            })()`);

            expect(exportRes.svgName.endsWith('.svg')).toBe(true);
            expect(exportRes.svgLen).toBeGreaterThan(500);
            expect(exportRes.svgHasDotPattern).toBe(true);
            expect(exportRes.pngName.endsWith('.png')).toBe(true);
            expect(exportRes.pngType).toBe('image/png');
            expect(exportRes.pngSize).toBeGreaterThan(1000);

            // 4. Open Focus Modal and verify Step 1 -> Step 3 replay + unified whiteboard surface
            const focusReplay = await page.evalJson<{
              modalOpen: boolean;
              focusSurface: string | null;
              step1Shapes: number;
              step2Shapes: number;
              step2CmpNewEntering: string | null;
              step3Shapes: number;
              finalAnimations: number;
            }>(`(async () => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              card?.querySelector('[data-testid="artifact-focus-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 260));
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const richView = modal?.querySelector('[data-testid="rich-artifact-view"]');
              const slider = modal?.querySelector('[data-testid="rich-replay-slider"]');
              const nextBtn = modal?.querySelector('[data-testid="rich-replay-next-btn"]');

              const setSliderValue = (val) => {
                if (!slider) return;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                setter?.call(slider, String(val));
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
              };

              setSliderValue(1);
              await new Promise((r) => setTimeout(r, 220));
              const step1Shapes = modal ? modal.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0;

              nextBtn?.click();
              await new Promise((r) => setTimeout(r, 90));
              const step2Shapes = modal ? modal.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0;
              const step2CmpNewEntering =
                modal?.querySelector('[data-shape-id="cmp-new"]')?.getAttribute('data-entering') ?? null;

              nextBtn?.click();
              await new Promise((r) => setTimeout(r, 850));
              const step3Shapes = modal ? modal.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0;
              const svg = modal?.querySelector('[data-testid="schema-sketch-svg"]');
              const finalAnimations = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function'
                      ? el.getAnimations().filter((a) => a.playState === 'running')
                      : [],
                  ).length
                : -1;

              return {
                modalOpen: Boolean(modal),
                focusSurface: richView?.getAttribute('data-rich-surface') ?? null,
                step1Shapes,
                step2Shapes,
                step2CmpNewEntering,
                step3Shapes,
                finalAnimations,
              };
            })()`);

            expect(focusReplay.modalOpen).toBe(true);
            expect(focusReplay.focusSurface).toBe('whiteboard');
            expect(focusReplay.step1Shapes).toBe(2);
            expect(focusReplay.step2Shapes).toBe(5);
            expect(focusReplay.step2CmpNewEntering).toBe('true');
            expect(focusReplay.step3Shapes).toBe(8);
            expect(focusReplay.finalAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-338-focus-replay.png');

            // 5. Light (paper) theme verification (clean + hand)
            await seedAndLoadTheme('paper');
            const paperClean = await inspectWhiteboard();

            expect(paperClean.theme).toBe('paper');
            expect(paperClean.richSurface).toBe('whiteboard');
            expect(paperClean.cardBgColor).toBe('rgb(252, 251, 248)');
            expect(paperClean.titleColor).toBe('rgb(24, 24, 27)');
            expect(paperClean.cardBgImage).toContain('radial-gradient');
            expect(paperClean.sketchBorderWidth).toBe('0px');
            expect(paperClean.inkToggleCount).toBe(1);
            expect(paperClean.leafOverlapCount).toBe(0);
            expect(paperClean.clippedTexts).toEqual([]);
            expect(paperClean.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-338-paper-clean.png');

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="sketch-style-hand-btn"]')?.click();
              return true;
            })()`);
            await sleep(160);
            const paperHand = await inspectWhiteboard();
            expect(paperHand.inkStyle).toBe('hand');
            expect(paperHand.cleanStrokeD).not.toBe(paperClean.cleanStrokeD);
            expect(paperHand.runningAnimations).toBe(0);

            await maybeCaptureScreenshot(page.cdp, 'issue-338-paper-hand.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 860, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
