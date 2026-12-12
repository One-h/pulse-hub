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

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_327_SCREENSHOTS === '1';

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

function buildVerticalScrollSketchBlock() {
  const shapes: Array<Record<string, unknown>> = [];
  const stages = [
    { title: '第一阶段 · 问题定位与线索收集', color: 'blue', summary: '确认长卷上限与默认缩放导致的文字拥挤问题' },
    { title: '第二阶段 · 矢量白板契约扩容', color: 'teal', summary: 'MAX_SKETCH_HEIGHT=6000，MAX_SKETCH_SHAPES=300' },
    { title: '第三阶段 · 可读缩放保底策略', color: 'violet', summary: '竖向 1:1 清晰字号，超宽触发 0.72 保底并支持横滑切换' },
    { title: '第四阶段 · Living Graph 滚动阅读', color: 'orange', summary: '12+ 节点默认 >= 0.85 清晰阅读，保留 Fit 总览与跳至最新' },
    { title: '第五阶段 · 提示词反拥挤引导', color: 'green', summary: '引导窄宽长高长卷或 append_block 分段竖向追加' },
    { title: '第六阶段 · 端到端视觉与性能验收', color: 'pink', summary: '静止态严格 0 FPS，PNG 单边不超过 8192px 安全上限' },
  ];

  let y = 24;
  stages.forEach((stage, idx) => {
    const groupId = `grp-${idx + 1}`;
    const cardAId = `card-a-${idx + 1}`;
    const cardBId = `card-b-${idx + 1}`;
    shapes.push(
      {
        id: groupId,
        kind: 'rect',
        x: 20,
        y,
        w: 580,
        h: 340,
        label: stage.title,
        color: stage.color,
        dashed: true,
      },
      {
        id: cardAId,
        kind: 'rect',
        x: 38,
        y: y + 48,
        w: 252,
        h: 112,
        text: `${stage.summary}\n清晰字号 13px，充足留白`,
        color: stage.color,
        fill: true,
        size: 13,
      },
      {
        id: cardBId,
        kind: 'ellipse',
        x: 332,
        y: y + 50,
        w: 244,
        h: 108,
        text: `里程碑 #${idx + 1}\n已通过校验`,
        color: 'green',
        fill: true,
        size: 13,
      },
      {
        id: `arrow-${idx + 1}`,
        kind: 'arrow',
        from: cardAId,
        to: cardBId,
        label: '交付',
        color: stage.color,
      },
      {
        id: `note-${idx + 1}`,
        kind: 'text',
        x: 38,
        y: y + 186,
        w: 540,
        text: `说明 ${idx + 1}：无需硬塞进一屏横图，竖向长卷自然延展阅读更轻松。`,
        color: 'default',
        size: 13,
      },
    );
    if (idx < stages.length - 1) {
      shapes.push({
        id: `next-arrow-${idx + 1}`,
        kind: 'arrow',
        points: [
          [310, y + 344],
          [310, y + 388],
        ],
        color: 'gray',
      });
    }
    y += 392;
  });

  return {
    type: 'sketch',
    id: 'vertical-scroll-sketch-327',
    title: '竖向长卷研发复盘白板',
    subtitle: '620 × 2400 清晰长卷阅读 · 1:1 字号不挤压',
    width: 620,
    height: 2400,
    style: 'clean',
    shapes,
  };
}

function buildUltraWideSketchBlock() {
  return {
    type: 'sketch',
    id: 'ultra-wide-sketch-327',
    title: '超宽架构拓扑（可读保底）',
    subtitle: '逻辑宽 1280px · 窄卡片自动触发可读保底',
    width: 1280,
    height: 440,
    style: 'clean',
    shapes: [
      { id: 'w-1', kind: 'rect', x: 24, y: 40, w: 240, h: 120, text: '入口网关\n速率限制与鉴权', color: 'blue', fill: true, size: 14 },
      { id: 'w-2', kind: 'rect', x: 340, y: 40, w: 240, h: 120, text: '核心总线\n事件路由与持久化', color: 'teal', fill: true, size: 14 },
      { id: 'w-3', kind: 'rect', x: 660, y: 40, w: 240, h: 120, text: '沙箱渲染\nWorker 双隔离执行', color: 'violet', fill: true, size: 14 },
      { id: 'w-4', kind: 'ellipse', x: 980, y: 40, w: 260, h: 120, text: '交付看板\n清晰可读无挤压', color: 'green', fill: true, size: 14 },
      { id: 'wa-1', kind: 'arrow', from: 'w-1', to: 'w-2', color: 'blue' },
      { id: 'wa-2', kind: 'arrow', from: 'w-2', to: 'w-3', color: 'teal' },
      { id: 'wa-3', kind: 'arrow', from: 'w-3', to: 'w-4', color: 'green' },
      { id: 'wn-1', kind: 'text', x: 24, y: 210, w: 1180, text: '即使在 440px 窄卡片内，也保持 >= 0.72 可读宽度并支持横向微滚与「适应宽度 / 100% 清晰」切换。', color: 'orange', size: 14 },
    ],
  };
}

function buildDense12NodeGraphOps() {
  const ops: Array<Record<string, unknown>> = [
    { seq: 1, branchId: 'main', ts: 1700001001000, actor: 'Agent', op: { op: 'upsert_group', id: 'g-1', title: '1. 需求梳理', tone: 'info' } },
    { seq: 2, branchId: 'main', ts: 1700001002000, actor: 'Agent', op: { op: 'upsert_group', id: 'g-2', title: '2. 契约扩容', tone: 'accent' } },
    { seq: 3, branchId: 'main', ts: 1700001003000, actor: 'Agent', op: { op: 'upsert_group', id: 'g-3', title: '3. 可读交互', tone: 'warning' } },
    { seq: 4, branchId: 'main', ts: 1700001004000, actor: 'Agent', op: { op: 'upsert_group', id: 'g-4', title: '4. 验收交付', tone: 'success' } },
  ];

  let seq = 5;
  for (let i = 1; i <= 12; i += 1) {
    const gIdx = Math.min(4, Math.ceil(i / 3));
    const status = i === 12 ? 'active' : i >= 10 ? 'decided' : 'verified';
    ops.push({
      seq: seq++,
      branchId: 'main',
      ts: 1700001000000 + seq * 1000,
      actor: 'Agent',
      op: {
        op: 'add_node',
        id: `n-${i}`,
        title: `阶段节点 #${i}`,
        summary: `清晰字号竖向阅读验证步骤 ${i}（不再缩成蚂蚁字）`,
        status,
        groupId: `g-${gIdx}`,
        fileRef: `src/module-${i}.ts:${10 + i}`,
      },
    });
    if (i > 1) {
      ops.push({
        seq: seq++,
        branchId: 'main',
        ts: 1700001000000 + seq * 1000,
        actor: 'Agent',
        op: {
          op: 'add_edge',
          from: `n-${i - 1}`,
          to: `n-${i}`,
          kind: i % 3 === 0 ? 'supports' : 'leads_to',
          label: `步骤 ${i}`,
        },
      });
    }
  }
  ops.push({
    seq: seq++,
    branchId: 'main',
    ts: 1700001099000,
    actor: 'Agent',
    op: { op: 'mark_milestone', title: '12 节点可读长卷就绪' },
  });
  return ops;
}

function buildIssue327Fixture() {
  const scrollWidgetId = 'com.pulsehub.artifact.vertical-sketch-327';
  const wideWidgetId = 'com.pulsehub.artifact.wide-sketch-327';
  const graphWidgetId = 'com.pulsehub.artifact.dense-graph-327';

  return {
    scrollWidgetId,
    wideWidgetId,
    graphWidgetId,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: scrollWidgetId,
          name: '竖向长卷研发复盘白板',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 660, h: 480 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: { kind: 'rich', artifactId: 'vertical-sketch-327', version: 1 },
        },
        logicJs: 'export function toContext(state) { return state; }',
        viewJs: 'export function render() { return false; }',
        viewHtml: null,
      },
      {
        manifest: {
          schemaVersion: '1.0',
          id: wideWidgetId,
          name: '超宽拓扑可读保底示例',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 420, h: 320 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: { kind: 'rich', artifactId: 'wide-sketch-327', version: 1 },
        },
        logicJs: 'export function toContext(state) { return state; }',
        viewJs: 'export function render() { return false; }',
        viewHtml: null,
      },
      {
        manifest: {
          schemaVersion: '1.0',
          id: graphWidgetId,
          name: '12 节点可读长卷图谱',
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
          artifact: { kind: 'graph', artifactId: 'dense-graph-327', version: 1 },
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
          widgetId: scrollWidgetId,
          x: 24,
          y: 84,
          w: 650,
          h: 420,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: graphWidgetId,
          x: 694,
          y: 84,
          w: 560,
          h: 420,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: wideWidgetId,
          x: 24,
          y: 528,
          w: 420,
          h: 260,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
      ],
    },
    states: {
      [scrollWidgetId]: {
        title: '竖向长卷研发复盘白板',
        subtitle: '620 × 2400 · 清晰字号自然竖向滚动',
        badge: '长卷阅读',
        badgeTone: 'accent',
        blocks: [buildVerticalScrollSketchBlock()],
      },
      [wideWidgetId]: {
        title: '超宽拓扑可读保底示例',
        subtitle: '1280px 宽白板在 420px 卡片下保底不压碎',
        blocks: [buildUltraWideSketchBlock()],
      },
      [graphWidgetId]: {
        title: '12 节点可读长卷图谱',
        subtitle: '默认 >= 0.85 可读缩放 · 支持一键切换总览',
        graph: {
          artifactId: 'dense-graph-327',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: 1700001000000 }],
          opsByBranch: { main: buildDense12NodeGraphOps() },
        },
      },
    },
  };
}

describe('L3: Vertical Scroll Reading & Readable Scale Floor for Living Graph & Sketch (#327)', () => {
  browserIt(
    'renders vertical-scroll sketch & 12+ node Living Graph at readable scale with smooth scroll, Fit toggle, Jump-to-Latest, SVG/PNG export, and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(`${baseUrl}/`, { waitAfterLoadMs: 350 });
            const fixture = buildIssue327Fixture();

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
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 700 });

            const scrollCardSel = `[data-widget-id="${fixture.scrollWidgetId}"]`;
            const wideCardSel = `[data-widget-id="${fixture.wideWidgetId}"]`;
            const graphCardSel = `[data-widget-id="${fixture.graphWidgetId}"] [data-testid="artifact-graph-card"]`;

            await page.waitFor(
              `(() => {
                const sketch = document.querySelector(${JSON.stringify(scrollCardSel)} + ' [data-testid="schema-sketch"]');
                const wide = document.querySelector(${JSON.stringify(wideCardSel)} + ' [data-testid="schema-sketch"]');
                const graph = document.querySelector(${JSON.stringify(graphCardSel)});
                return sketch?.getAttribute('data-sketch-settled') === 'true'
                  && wide?.getAttribute('data-sketch-zoom-mode') === 'readable-floor'
                  && graph?.getAttribute('data-graph-view-mode') === 'readable';
              })()`,
              12_000,
            );
            await sleep(500);

            // 1. Verify vertical scroll sketch & 12-node Living Graph readable defaults
            const initialCheck = await page.evalJson<{
              scrollCardBodyOverflow: boolean;
              scrollSvgHeight: number;
              scrollSketchScale: number;
              wideZoomMode: string | null;
              wideScale: number;
              wideStageOverflowX: boolean;
              graphViewMode: string | null;
              graphDirection: string | null;
              graphAutoFit: string | null;
              graphScale: number;
              hasScrollbar: boolean;
              runningAnimations: number;
              graphText: string;
            }>(`(() => {
              const scrollCard = document.querySelector(${JSON.stringify(scrollCardSel)});
              const body = scrollCard?.querySelector('.schema-card-body');
              const sketch = scrollCard?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const wide = document.querySelector(${JSON.stringify(wideCardSel)} + ' [data-testid="schema-sketch"]');
              const wideStage = wide?.querySelector('[data-testid="schema-sketch-stage"]');
              const graph = document.querySelector(${JSON.stringify(graphCardSel)});
              const anims = Array.from(document.querySelectorAll('.schema-sketch-svg *, .artifact-graph-viewport-layer *'))
                .flatMap((el) => typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []);
              return {
                scrollCardBodyOverflow: Boolean(body && body.scrollHeight > body.clientHeight + 200),
                scrollSvgHeight: Math.round(svg?.getBoundingClientRect().height ?? 0),
                scrollSketchScale: Number(sketch?.getAttribute('data-sketch-scale') ?? '0'),
                wideZoomMode: wide?.getAttribute('data-sketch-zoom-mode') ?? null,
                wideScale: Number(wide?.getAttribute('data-sketch-scale') ?? '0'),
                wideStageOverflowX: Boolean(wideStage && wideStage.scrollWidth > wideStage.clientWidth + 40),
                graphViewMode: graph?.getAttribute('data-graph-view-mode') ?? null,
                graphDirection: graph?.getAttribute('data-graph-direction') ?? null,
                graphAutoFit: graph?.getAttribute('data-graph-auto-fit') ?? null,
                graphScale: Number(graph?.getAttribute('data-graph-scale') ?? '0'),
                hasScrollbar: Boolean(graph?.querySelector('[data-testid="graph-readable-scrollbar"]')),
                runningAnimations: anims.length,
                graphText: graph?.textContent ?? '',
              };
            })()`);

            expect(initialCheck.scrollCardBodyOverflow).toBe(true);
            expect(initialCheck.scrollSvgHeight).toBeGreaterThan(1800);
            expect(initialCheck.scrollSketchScale).toBeGreaterThanOrEqual(0.72);
            expect(initialCheck.wideZoomMode).toBe('readable-floor');
            expect(initialCheck.wideScale).toBeCloseTo(0.72, 2);
            expect(initialCheck.wideStageOverflowX).toBe(true);
            expect(initialCheck.graphViewMode).toBe('readable');
            expect(initialCheck.graphDirection).toBe('TB');
            expect(initialCheck.graphAutoFit).toBe('false');
            expect(initialCheck.graphScale).toBeGreaterThanOrEqual(0.85);
            expect(initialCheck.hasScrollbar).toBe(true);
            expect(initialCheck.runningAnimations).toBe(0);
            for (const jargon of ['0 FPS', 'com.pulsehub.', '--ph-']) {
              expect(initialCheck.graphText).not.toContain(jargon);
            }

            await maybeCaptureScreenshot(page.cdp, 'issue-327-readable-overview.png');

            // 2. Verify ultra-wide sketch Fit / 100% toggle
            const wideToggle = await page.evalJson<{
              fitMode: string | null;
              fitHasScrollX: boolean;
              fullMode: string | null;
              fullScale: number;
              fullHasScrollX: boolean;
            }>(`(async () => {
              const wide = document.querySelector(${JSON.stringify(wideCardSel)} + ' [data-testid="schema-sketch"]');
              const stage = wide?.querySelector('[data-testid="schema-sketch-stage"]');
              wide?.querySelector('[data-testid="sketch-zoom-fit-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 80));
              const fitMode = wide?.getAttribute('data-sketch-zoom-mode') ?? null;
              const fitHasScrollX = Boolean(stage && stage.scrollWidth > stage.clientWidth + 4);

              wide?.querySelector('[data-testid="sketch-zoom-full-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 80));
              const fullMode = wide?.getAttribute('data-sketch-zoom-mode') ?? null;
              const fullScale = Number(wide?.getAttribute('data-sketch-scale') ?? '0');
              const fullHasScrollX = Boolean(stage && stage.scrollWidth > stage.clientWidth + 40);
              return { fitMode, fitHasScrollX, fullMode, fullScale, fullHasScrollX };
            })()`);

            expect(wideToggle.fitMode).toBe('fit');
            expect(wideToggle.fitHasScrollX).toBe(false);
            expect(wideToggle.fullMode).toBe('full');
            expect(wideToggle.fullScale).toBe(1);
            expect(wideToggle.fullHasScrollX).toBe(true);

            // 3. Verify wheel scroll inside vertical-scroll sketch card works without moving outer canvas (#309)
            const sketchScrollPt = await page.evalJson<{
              x: number;
              y: number;
              outerBefore: string;
            }>(`(() => {
              const card = document.querySelector(${JSON.stringify(scrollCardSel)});
              const body = card?.querySelector('.schema-card-body');
              const r = body?.getBoundingClientRect();
              const outerStage = document.querySelector('.hybrid-canvas-stage');
              return {
                x: Math.round((r?.left ?? 0) + (r?.width ?? 0) / 2),
                y: Math.round((r?.top ?? 0) + (r?.height ?? 0) / 2),
                outerBefore: outerStage?.style.transform ?? '',
              };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: sketchScrollPt.x,
              y: sketchScrollPt.y,
              deltaX: 0,
              deltaY: 320,
            });
            await sleep(100);

            const afterSketchWheel = await page.evalJson<{
              scrollTop: number;
              outerAfter: string;
            }>(`(() => {
              const body = document.querySelector(${JSON.stringify(scrollCardSel)} + ' .schema-card-body');
              const outerStage = document.querySelector('.hybrid-canvas-stage');
              return {
                scrollTop: Math.round(body?.scrollTop ?? 0),
                outerAfter: outerStage?.style.transform ?? '',
              };
            })()`);
            expect(afterSketchWheel.scrollTop).toBeGreaterThan(150);
            expect(afterSketchWheel.outerAfter).toBe(sketchScrollPt.outerBefore);

            // 4. Verify SVG and PNG export (with <= 8192px texture cap) on vertical-scroll sketch
            const exportRes = await page.evalJson<{
              svgOk: boolean;
              pngRequested: boolean;
              pngSize: number;
            }>(`(async () => {
              let svgMarkup = '';
              let pngTriggered = false;
              let pngBlobSize = 0;
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              const origClick = HTMLAnchorElement.prototype.click;
              URL.createObjectURL = (blob) => {
                if (blob && blob.type && blob.type.includes('svg') && !svgMarkup) {
                  blob.text().then((t) => { svgMarkup = t; });
                }
                if (blob && blob.type && blob.type.includes('png')) {
                  pngBlobSize = blob.size;
                }
                return origCreateObjectURL(blob);
              };
              HTMLAnchorElement.prototype.click = function () {
                if (this.download && this.download.endsWith('.png')) {
                  pngTriggered = true;
                }
              };
              try {
                const card = document.querySelector(${JSON.stringify(scrollCardSel)});
                card?.querySelector('[data-testid="sketch-export-svg-btn"]')?.click();
                await new Promise((r) => setTimeout(r, 80));
                card?.querySelector('[data-testid="sketch-export-png-btn"]')?.click();
                await new Promise((r) => setTimeout(r, 450));
              } finally {
                URL.createObjectURL = origCreateObjectURL;
                HTMLAnchorElement.prototype.click = origClick;
              }
              return {
                svgOk: svgMarkup.includes('viewBox="0 0 620 2348"'),
                pngRequested: pngTriggered,
                pngSize: pngBlobSize,
              };
            })()`);
            expect(exportRes.svgOk).toBe(true);
            expect(exportRes.pngRequested).toBe(true);
            expect(exportRes.pngSize).toBeGreaterThan(1000);

            // 5. Verify Living Graph wheel vertical scroll (#309), Jump-to-Latest, and Fit overview toggle in card mode
            const graphActivatePt = await page.evalJson<{
              x: number;
              y: number;
              stageX: number;
              stageY: number;
              panYBefore: number;
              outerBefore: string;
            }>(`(() => {
              const dragBar = document.querySelector(${JSON.stringify(`[data-widget-id="${fixture.graphWidgetId}"] .widget-drag-bar`)});
              const dr = dragBar?.getBoundingClientRect();
              const graph = document.querySelector(${JSON.stringify(graphCardSel)});
              const stage = graph?.querySelector('[data-testid="graph-stage"]');
              const sr = stage?.getBoundingClientRect();
              const outerStage = document.querySelector('.hybrid-canvas-stage');
              return {
                x: Math.round((dr?.left ?? 0) + 32),
                y: Math.round((dr?.top ?? 0) + (dr?.height ?? 0) / 2),
                stageX: Math.round((sr?.left ?? 0) + (sr?.width ?? 0) * 0.5),
                stageY: Math.round((sr?.top ?? 0) + (sr?.height ?? 0) * 0.5),
                panYBefore: Number(graph?.getAttribute('data-graph-pan-y') ?? '0'),
                outerBefore: outerStage?.style.transform ?? '',
              };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: graphActivatePt.x,
              y: graphActivatePt.y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: graphActivatePt.x,
              y: graphActivatePt.y,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });
            await page.waitFor(
              `document.querySelector(${JSON.stringify(graphCardSel)})?.getAttribute('data-graph-wheel-active') === 'true'`,
              5_000,
            );

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: graphActivatePt.stageX,
              y: graphActivatePt.stageY,
              deltaX: 0,
              deltaY: 220,
            });
            await sleep(120);

            const afterGraphWheel = await page.evalJson<{
              viewMode: string | null;
              panY: number;
              outerAfter: string;
            }>(`(() => {
              const graph = document.querySelector(${JSON.stringify(graphCardSel)});
              const outerStage = document.querySelector('.hybrid-canvas-stage');
              return {
                viewMode: graph?.getAttribute('data-graph-view-mode') ?? null,
                panY: Number(graph?.getAttribute('data-graph-pan-y') ?? '0'),
                outerAfter: outerStage?.style.transform ?? '',
              };
            })()`);
            expect(afterGraphWheel.viewMode).toBe('readable');
            expect(afterGraphWheel.panY).toBeLessThan(graphActivatePt.panYBefore - 100);
            expect(afterGraphWheel.outerAfter).toBe(graphActivatePt.outerBefore);

            // Click Jump to Latest -> latest node n-12 is visible inside stage
            await page.evalJson(`(() => {
              document.querySelector(${JSON.stringify(graphCardSel)} + ' [data-testid="graph-jump-latest-btn"]')?.click();
              return true;
            })()`);
            await sleep(250);

            const latestVisible = await page.evalJson<boolean>(`(() => {
              const graph = document.querySelector(${JSON.stringify(graphCardSel)});
              const stage = graph?.querySelector('[data-testid="graph-stage"]');
              const n12 = graph?.querySelector('[data-testid="graph-node-n-12"]');
              const sr = stage?.getBoundingClientRect();
              const nr = n12?.getBoundingClientRect();
              return Boolean(sr && nr && nr.top >= sr.top - 4 && nr.bottom <= sr.bottom + 4);
            })()`);
            expect(latestVisible).toBe(true);

            // Click Fit -> switches to full-graph overview (auto-fit=true, scale < 0.85)
            await page.evalJson(`(() => {
              document.querySelector(${JSON.stringify(graphCardSel)} + ' [data-testid="graph-fit-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector(${JSON.stringify(graphCardSel)})?.getAttribute('data-graph-auto-fit') === 'true'`,
              5_000,
            );
            await sleep(250);

            const fitState = await page.evalJson<{
              viewMode: string | null;
              autoFit: string | null;
              scale: number;
            }>(`(() => {
              const graph = document.querySelector(${JSON.stringify(graphCardSel)});
              return {
                viewMode: graph?.getAttribute('data-graph-view-mode') ?? null,
                autoFit: graph?.getAttribute('data-graph-auto-fit') ?? null,
                scale: Number(graph?.getAttribute('data-graph-scale') ?? '1'),
              };
            })()`);
            expect(fitState.viewMode).toBe('fit');
            expect(fitState.autoFit).toBe('true');
            expect(fitState.scale).toBeLessThan(0.85);

            await maybeCaptureScreenshot(page.cdp, 'issue-327-graph-fit-overview.png');

            // Switch back to Readable mode
            await page.evalJson(`(() => {
              document.querySelector(${JSON.stringify(graphCardSel)} + ' [data-testid="graph-readable-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector(${JSON.stringify(graphCardSel)})?.getAttribute('data-graph-view-mode') === 'readable'`,
              5_000,
            );

            // 6. Open Focus Modal for 12-node Living Graph and verify readable scale + scroll
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.graphWidgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            const focusGraphSel = `[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]`;
            await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(focusGraphSel)}))`, 10_000);
            await sleep(300);

            const focusGraphCheck = await page.evalJson<{
              viewMode: string | null;
              scale: number;
              direction: string | null;
            }>(`(() => {
              const g = document.querySelector(${JSON.stringify(focusGraphSel)});
              return {
                viewMode: g?.getAttribute('data-graph-view-mode') ?? null,
                scale: Number(g?.getAttribute('data-graph-scale') ?? '0'),
                direction: g?.getAttribute('data-graph-direction') ?? null,
              };
            })()`);
            expect(focusGraphCheck.viewMode).toBe('readable');
            expect(focusGraphCheck.scale).toBeGreaterThanOrEqual(0.85);
            expect(focusGraphCheck.direction).toBe('TB');

            await maybeCaptureScreenshot(page.cdp, 'issue-327-focus-graph-readable.png');

            // Close graph Focus Modal
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-close-btn"]')?.click();
              return true;
            })()`);
            await sleep(160);

            // 7. Open Focus Modal for 620x2400 vertical-scroll sketch and verify 1:1 scale + smooth vertical scroll
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.scrollWidgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="schema-sketch"]')?.getAttribute('data-sketch-zoom-mode') === 'vertical-1x'`,
              10_000,
            );
            await sleep(300);

            const focusSketchCheck = await page.evalJson<{
              zoomMode: string | null;
              scale: number;
              svgWidth: number;
              svgHeight: number;
              canScrollY: boolean;
              scrolledTop: number;
              overflowY: string;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const body =
                modal?.querySelector('.rich-artifact-card-body') ??
                modal?.querySelector('[data-testid="artifact-focus-body"]');
              const sketch = modal?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const r = svg?.getBoundingClientRect();
              if (body) body.scrollTop = 480;
              return {
                zoomMode: sketch?.getAttribute('data-sketch-zoom-mode') ?? null,
                scale: Number(sketch?.getAttribute('data-sketch-scale') ?? '0'),
                svgWidth: Math.round(r?.width ?? 0),
                svgHeight: Math.round(r?.height ?? 0),
                canScrollY: Boolean(body && body.scrollHeight > body.clientHeight + 500),
                scrolledTop: Math.round(body?.scrollTop ?? 0),
                overflowY: body ? window.getComputedStyle(body).overflowY : '',
              };
            })()`);
            expect(focusSketchCheck.zoomMode).toBe('vertical-1x');
            expect(focusSketchCheck.scale).toBe(1);
            expect(focusSketchCheck.svgWidth).toBe(620);
            expect(focusSketchCheck.svgHeight).toBe(2348);
            expect(focusSketchCheck.canScrollY).toBe(true);
            expect(focusSketchCheck.scrolledTop).toBeGreaterThanOrEqual(400);
            expect(focusSketchCheck.overflowY).toBe('auto');

            await maybeCaptureScreenshot(page.cdp, 'issue-327-focus-sketch-vertical.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    90_000,
  );
});
