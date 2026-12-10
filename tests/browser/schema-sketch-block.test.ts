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
const SPLIT_OPEN_KEY = 'pulse-hub:acp-focus:split-open';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_320_SCREENSHOTS === '1';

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

function buildDailyBoardSketch() {
  return {
    type: 'sketch',
    id: 'daily-board-sketch',
    title: '今日工作看板',
    subtitle: '左侧分项推进 · 右侧焦点成果 · 下方合流链路',
    width: 640,
    height: 360,
    style: 'clean',
    shapes: [
      // Left outer group frame + 4 semantic color sub-boxes
      {
        id: 'group-work',
        kind: 'rect',
        x: 16,
        y: 16,
        w: 316,
        h: 222,
        label: '核心任务分区',
        color: 'blue',
        dashed: true,
      },
      {
        id: 'sub-contract',
        kind: 'rect',
        x: 28,
        y: 52,
        w: 138,
        h: 78,
        text: '契约与校验\nRust + MCP 同步',
        color: 'green',
        fill: true,
      },
      {
        id: 'sub-render',
        kind: 'rect',
        x: 180,
        y: 52,
        w: 138,
        h: 78,
        text: '白板双风格\n细线与手绘引擎',
        color: 'teal',
        fill: true,
      },
      {
        id: 'sub-wrap',
        kind: 'rect',
        x: 28,
        y: 144,
        w: 138,
        h: 78,
        text: '中英混合折行\nwrapSketchText',
        color: 'violet',
        fill: true,
      },
      {
        id: 'sub-export',
        kind: 'rect',
        x: 180,
        y: 144,
        w: 138,
        h: 78,
        text: '矢量与高清导出\nSVG + 2x PNG',
        color: 'orange',
        fill: true,
      },
      // Right completion area: large ellipse + annotation
      {
        id: 'group-done',
        kind: 'rect',
        x: 348,
        y: 16,
        w: 276,
        h: 222,
        label: '完成区与焦点结论',
        color: 'gray',
      },
      {
        id: 'focus-ellipse',
        kind: 'ellipse',
        x: 374,
        y: 52,
        w: 224,
        h: 110,
        text: '今日达成 92%\n11 / 12 项验收通过',
        color: 'green',
        fill: true,
        size: 14,
      },
      {
        id: 'focus-note',
        kind: 'text',
        x: 368,
        y: 176,
        w: 236,
        text: '结论：入场后保持完全静止，无常驻动画消耗。',
        color: 'pink',
        size: 12,
      },
      // Divider line + bottom 2-node arrow confluence
      {
        id: 'divider',
        kind: 'line',
        points: [
          [16, 252],
          [624, 252],
        ],
        color: 'gray',
        dashed: true,
      },
      {
        id: 'flow-a',
        kind: 'rect',
        x: 24,
        y: 264,
        w: 146,
        h: 34,
        text: '本地快速单测',
        color: 'blue',
        fill: true,
        size: 12,
      },
      {
        id: 'flow-b',
        kind: 'rect',
        x: 24,
        y: 310,
        w: 146,
        h: 34,
        text: '真实浏览器实测',
        color: 'teal',
        fill: true,
        size: 12,
      },
      {
        id: 'flow-target',
        kind: 'polygon',
        points: [
          [284, 272],
          [400, 272],
          [424, 304],
          [400, 336],
          [284, 336],
        ],
        text: 'PR 就绪',
        color: 'yellow',
        fill: true,
      },
      {
        id: 'arrow-a',
        kind: 'arrow',
        from: 'flow-a',
        to: 'flow-target',
        color: 'blue',
      },
      {
        id: 'arrow-b',
        kind: 'arrow',
        from: 'flow-b',
        to: 'flow-target',
        label: '合流',
        color: 'teal',
      },
      {
        id: 'curve-accent',
        kind: 'curve',
        points: [
          [458, 330],
          [510, 272],
          [562, 318],
          [608, 276],
        ],
        color: 'red',
      },
    ],
  };
}

function buildIssue320Fixture() {
  const boardWidgetId = 'com.pulsehub.artifact.daily-board-320';
  const graphWidgetId = 'com.pulsehub.artifact.arch-sketch-graph-320';
  const sessionId = 'acp-320-demo';

  const canvases = [{ id: 'default', name: 'Issue 320 QA', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: boardWidgetId,
        name: '今日工作看板',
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
        artifact: {
          kind: 'rich',
          artifactId: 'daily-board-320',
          sourceSessionId: sessionId,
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
        id: graphWidgetId,
        name: '架构图解树',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 540, h: 460 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'graph',
          artifactId: 'arch-sketch-graph-320',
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
        widgetId: boardWidgetId,
        x: 24,
        y: 24,
        w: 660,
        h: 490,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: graphWidgetId,
        x: 704,
        y: 24,
        w: 540,
        h: 490,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
  };

  const graphOps = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700002001000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-design', title: '方案图解', tone: 'accent' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700002002000,
      actor: 'Claude Code',
      op: {
        op: 'add_node',
        id: 'n-sketch',
        title: '白板节点示例',
        summary: '图谱节点内嵌 type: "sketch"',
        status: 'decided',
        groupId: 'g-design',
        blocks: [
          {
            type: 'sketch',
            id: 'node-sketch-1',
            title: '请求合流示意',
            width: 380,
            height: 170,
            style: 'clean',
            shapes: [
              {
                id: 'in-1',
                kind: 'rect',
                x: 16,
                y: 22,
                w: 110,
                h: 54,
                text: '主会话',
                color: 'blue',
                fill: true,
              },
              {
                id: 'in-2',
                kind: 'rect',
                x: 16,
                y: 94,
                w: 110,
                h: 54,
                text: '观察者',
                color: 'teal',
                fill: true,
              },
              {
                id: 'out-1',
                kind: 'ellipse',
                x: 214,
                y: 50,
                w: 140,
                h: 68,
                text: '画布白板',
                color: 'green',
                fill: true,
              },
              { id: 'e1', kind: 'arrow', from: 'in-1', to: 'out-1', color: 'blue' },
              { id: 'e2', kind: 'arrow', from: 'in-2', to: 'out-1', color: 'teal' },
            ],
          },
        ],
      },
    },
  ];

  const states = {
    [boardWidgetId]: {
      title: '今日工作看板',
      subtitle: '2D 矢量白板积木 · 细线 / 手绘双风格演示',
      badge: '92% 达成',
      badgeTone: 'success',
      blocks: [buildDailyBoardSketch()],
    },
    [graphWidgetId]: {
      title: '架构图解树',
      subtitle: 'Living Graph 内嵌 Sketch 白板',
      artifactId: 'arch-sketch-graph-320',
      graph: {
        artifactId: 'arch-sketch-graph-320',
        activeBranchId: 'main',
        branches: [
          {
            branchId: 'main',
            title: 'main',
            sourceSessionId: sessionId,
            createdAt: 1700002000000,
          },
        ],
        opsByBranch: { main: graphOps },
      },
    },
  };

  const sessions = [
    {
      sessionId,
      canvasId: 'default',
      title: '可视化协作助手',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      x: 704,
      y: 540,
      w: 540,
      h: 210,
      visible: true,
      zIndex: 3,
      pinned: false,
      status: 'done',
      autoDeliverArtifacts: true,
      createdAt: 1000,
      updatedAt: 2000,
      timeline: [
        {
          id: 'u-1',
          kind: 'user',
          text: '整理今日工作看板与架构图解',
          ts: 1000,
        },
        {
          id: 'a-1',
          kind: 'assistant',
          text: '已生成「今日工作看板」与「架构图解树」，可在右侧分屏查看矢量白板并切换细线/手绘风格。',
          ts: 2000,
        },
      ],
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions, boardWidgetId, graphWidgetId, sessionId };
}

describe('L3: SchemaCard type: "sketch" Vector Whiteboard Browser E2E (#320)', () => {
  browserIt(
    'renders 2D board in rich card, Living Graph node, and AcpFocusModal split pane across dark/light themes, clean/hand toggle, SVG export, and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue320Fixture();

            const seedForTheme = async (themeId: 'obsidian' | 'paper') => {
              await page.evalJson(`(() => {
                localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, ${JSON.stringify(themeId)});
                localStorage.setItem(${JSON.stringify(SPLIT_OPEN_KEY)}, 'true');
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
                localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.sessions))});
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 950 });
            };

            // 1. Dark theme (Obsidian) verification
            await seedForTheme('obsidian');

            // Wait for entrance animation settlement (strict 0 FPS idle)
            await sleep(850);

            const darkCleanState = await page.evalJson<{
              theme: string | null;
              shapeCount: number;
              settled: string | null;
              runningAnimations: number;
              svgWidth: number;
              svgHeight: number;
              cleanStrokeD: string;
              darkBlueInk: string;
              cardText: string;
              graphNodeHasSketch: boolean;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.boardWidgetId}"]');
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              const rect = svg?.getBoundingClientRect();
              const firstStroke = sketch?.querySelector('[data-shape-id="sub-contract"] .schema-sketch-stroke-path');
              const anims = svg
                ? Array.from(svg.querySelectorAll('*')).flatMap((el) =>
                    typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.playState === 'running') : []
                  )
                : [];
              const graphNode = document.querySelector('[data-widget-id="${fixture.graphWidgetId}"] [data-testid="graph-node-n-sketch"]');
              return {
                theme: document.documentElement.dataset.theme ?? null,
                shapeCount: sketch ? sketch.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0,
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
                runningAnimations: anims.length,
                svgWidth: Math.round(rect?.width ?? 0),
                svgHeight: Math.round(rect?.height ?? 0),
                cleanStrokeD: firstStroke?.getAttribute('d') ?? '',
                darkBlueInk: svg ? getComputedStyle(svg).getPropertyValue('--ph-sketch-ink-blue').trim() : '',
                cardText: card?.textContent ?? '',
                graphNodeHasSketch: Boolean(graphNode?.querySelector('[data-testid="schema-sketch-svg"]')),
              };
            })()`);

            expect(darkCleanState.theme).toBe('obsidian');
            expect(darkCleanState.shapeCount).toBe(15);
            expect(darkCleanState.settled).toBe('true');
            expect(darkCleanState.runningAnimations).toBe(0);
            expect(darkCleanState.svgWidth).toBeGreaterThan(300);
            expect(darkCleanState.svgHeight).toBeGreaterThan(180);
            expect(darkCleanState.darkBlueInk).toBe('#60a5fa');
            expect(darkCleanState.graphNodeHasSketch).toBe(true);

            // Non-developer mode zero internal jargon
            for (const jargon of ['0 FPS', 'canvas-worker', 'html-sandbox', 'com.pulsehub.', '--ph-']) {
              expect(darkCleanState.cardText).not.toContain(jargon);
            }

            await maybeCaptureScreenshot(page.cdp, 'issue-320-dark-clean-board.png');

            // 2. Toggle Clean -> Hand style and verify deterministic path swap + capture screenshot
            const handToggleRes = await page.evalJson<{
              styleAttr: string | null;
              handStrokeD: string;
            }>(`(async () => {
              const card = document.querySelector('[data-widget-id="${fixture.boardWidgetId}"]');
              const btn = card?.querySelector('[data-testid="sketch-style-hand-btn"]');
              btn?.click();
              await new Promise((r) => setTimeout(r, 120));
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const firstStroke = sketch?.querySelector('[data-shape-id="sub-contract"] .schema-sketch-stroke-path');
              return {
                styleAttr: sketch?.getAttribute('data-sketch-style') ?? null,
                handStrokeD: firstStroke?.getAttribute('d') ?? '',
              };
            })()`);

            expect(handToggleRes.styleAttr).toBe('hand');
            expect(handToggleRes.handStrokeD.length).toBeGreaterThan(20);
            expect(handToggleRes.handStrokeD).not.toBe(darkCleanState.cleanStrokeD);

            await maybeCaptureScreenshot(page.cdp, 'issue-320-dark-hand-board.png');

            // 3. Verify SVG export button produces standalone SVG with resolved colors
            const svgExportCheck = await page.evalJson<{
              filename: string;
              svgLength: number;
              hasXmlns: boolean;
              hasResolvedInk: boolean;
              hasUnresolvedCssVar: boolean;
            }>(`(async () => {
              let capturedFilename = '';
              let capturedBlob = null;
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              const origClick = HTMLAnchorElement.prototype.click;
              URL.createObjectURL = (blob) => {
                capturedBlob = blob;
                return 'blob:mock-sketch-export';
              };
              HTMLAnchorElement.prototype.click = function () {
                if (this.download) capturedFilename = this.download;
              };
              try {
                const card = document.querySelector('[data-widget-id="${fixture.boardWidgetId}"]');
                const exportBtn = card?.querySelector('[data-testid="sketch-export-svg-btn"]');
                exportBtn?.click();
              } finally {
                URL.createObjectURL = origCreateObjectURL;
                HTMLAnchorElement.prototype.click = origClick;
              }
              const markup = capturedBlob ? await capturedBlob.text() : '';
              return {
                filename: capturedFilename,
                svgLength: markup.length,
                hasXmlns: markup.includes('xmlns="http://www.w3.org/2000/svg"'),
                hasResolvedInk: markup.includes('#60a5fa'),
                hasUnresolvedCssVar: markup.includes('var(--ph-sketch-ink-blue)'),
              };
            })()`);

            expect(svgExportCheck.filename.endsWith('.svg')).toBe(true);
            expect(svgExportCheck.svgLength).toBeGreaterThan(500);
            expect(svgExportCheck.hasXmlns).toBe(true);
            expect(svgExportCheck.hasResolvedInk).toBe(true);
            expect(svgExportCheck.hasUnresolvedCssVar).toBe(false);

            // Switch back to clean before opening Focus modal so split pane shows crisp clean board
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.boardWidgetId}"] [data-testid="sketch-style-clean-btn"]')?.click();
              return true;
            })()`);

            // 4. Open AcpFocusModal split pane and verify sketch renders inside right pane
            const focusCheck = await page.evalJson<{
              modalOpen: boolean;
              splitOpen: string | null;
              paneHasSketch: boolean;
              paneShapes: number;
              paneRectW: number;
            }>(`(async () => {
              const focusBtn = document.querySelector('[data-session-id="${fixture.sessionId}"] .acp-focus-btn');
              focusBtn?.click();
              await new Promise((r) => setTimeout(r, 220));
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const pane = modal?.querySelector('[data-testid="acp-focus-artifact-pane"]');
              const svg = pane?.querySelector('[data-testid="schema-sketch-svg"]');
              const r = svg?.getBoundingClientRect();
              return {
                modalOpen: Boolean(modal),
                splitOpen: modal?.getAttribute('data-split-open') ?? null,
                paneHasSketch: Boolean(svg),
                paneShapes: pane ? pane.querySelectorAll('[data-testid="schema-sketch-shape"]').length : 0,
                paneRectW: Math.round(r?.width ?? 0),
              };
            })()`);

            expect(focusCheck.modalOpen).toBe(true);
            expect(focusCheck.splitOpen).toBe('true');
            expect(focusCheck.paneHasSketch).toBe(true);
            expect(focusCheck.paneShapes).toBe(15);
            expect(focusCheck.paneRectW).toBeGreaterThan(220);

            await sleep(750);
            await maybeCaptureScreenshot(page.cdp, 'issue-320-acp-focus-split.png');

            // Close AcpFocusModal
            await page.evalJson(`(() => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const closeBtn = modal ? Array.from(modal.querySelectorAll('.acp-focus-header button')).pop() : null;
              closeBtn?.click();
              return true;
            })()`);
            await sleep(140);

            // 5. Light theme (Paper) verification
            await seedForTheme('paper');
            await sleep(850);

            const lightState = await page.evalJson<{
              theme: string | null;
              lightBlueInk: string;
              lightBoardBg: string;
              settled: string | null;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.boardWidgetId}"]');
              const sketch = card?.querySelector('[data-testid="schema-sketch"]');
              const svg = sketch?.querySelector('[data-testid="schema-sketch-svg"]');
              return {
                theme: document.documentElement.dataset.theme ?? null,
                lightBlueInk: svg ? getComputedStyle(svg).getPropertyValue('--ph-sketch-ink-blue').trim() : '',
                lightBoardBg: svg ? getComputedStyle(svg).getPropertyValue('--ph-sketch-board-bg').trim() : '',
                settled: sketch?.getAttribute('data-sketch-settled') ?? null,
              };
            })()`);

            expect(lightState.theme).toBe('paper');
            expect(lightState.lightBlueInk).toBe('#2563eb');
            expect(lightState.lightBoardBg).toBe('#fcfbf8');
            expect(lightState.settled).toBe('true');

            await maybeCaptureScreenshot(page.cdp, 'issue-320-light-clean-board.png');

            // 6. Zero uncaught page / console errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 780, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
