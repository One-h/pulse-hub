import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import {
  normalizeSketchBlock,
  resolveShapeBox,
  wrapSketchText,
} from '@features/widgets/renderers/schema-blocks/sketchLayout';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_RICH_HISTORY_KEY = 'pulse-hub:preview:rich-history';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_417_SCREENSHOTS === '1';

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

const DIRTY_32A462B9_RAW = {
  type: 'sketch' as const,
  id: 'observer-acp-32a462b9-dirty',
  title: 'observer-acp-32a462b9 脏卡自动解叠兜底',
  subtitle: '原图 4 框同处 x=270 严重重叠 -> 自动纵向错开 +16px 并重算箭头',
  layout: 'free' as const,
  width: 640,
  height: 420,
  shapes: [
    {
      id: 'check',
      kind: 'rect' as const,
      x: 270,
      y: 110,
      w: 220,
      h: 88,
      label: 'check · 权限校验',
      text: '校验本地服务 Bearer Token 与来源会话',
      color: 'blue' as const,
      fill: true,
    },
    {
      id: 'codeHit',
      kind: 'rect' as const,
      x: 270,
      y: 122,
      w: 220,
      h: 88,
      label: 'codeHit · 代码命中',
      text: '定位 observer.rs 摘要与 flow 路由入口',
      color: 'teal' as const,
      fill: true,
    },
    {
      id: 'cliQuery',
      kind: 'rect' as const,
      x: 270,
      y: 136,
      w: 220,
      h: 88,
      label: 'cliQuery · CLI 查询',
      text: '检查 acp 会话增量事件与参数边界',
      color: 'orange' as const,
      fill: true,
    },
    {
      id: 'v2Gap',
      kind: 'rect' as const,
      x: 270,
      y: 148,
      w: 220,
      h: 88,
      label: 'v2Gap · V2 缺口',
      text: '补齐 free 碰撞检测与 flow 自动排版',
      color: 'red' as const,
      fill: true,
    },
    { id: 'arr-1', kind: 'arrow' as const, from: 'check', to: 'codeHit', label: '命中' },
    { id: 'arr-2', kind: 'arrow' as const, from: 'codeHit', to: 'cliQuery', label: '追踪' },
    { id: 'arr-3', kind: 'arrow' as const, from: 'cliQuery', to: 'v2Gap', label: '定位' },
  ],
};

function buildIssue417Fixture() {
  const flowWidgetId = 'com.pulsehub.artifact.flow-topo-417';
  const flowArtifactId = 'flow-topo-417';
  const deoverlapWidgetId = 'com.pulsehub.artifact.dirty-32a462b9-417';
  const deoverlapArtifactId = 'dirty-32a462b9-417';

  const step1State = {
    title: 'Drawcast 自动拓扑排查白板',
    subtitle: 'type: "diagram" -> "flow" 自动排版 · 分组/多形状/状态语义色',
    surface: 'whiteboard',
    inkStyle: 'hand',
    badge: '排查中',
    badgeTone: 'accent',
    blocks: [
      {
        id: 'flow-main',
        type: 'diagram',
        direction: 'right',
        label: '请求链路与门禁验证拓扑',
        groups: [
          { id: 'ingress', label: '入口与判定', color: 'blue' },
        ],
        nodes: [
          {
            id: 'req',
            label: '网关接入',
            sub: 'POST /deliver',
            shape: 'ellipse',
            color: 'teal',
            state: 'done',
            group: 'ingress',
          },
          {
            id: 'gate',
            label: 'Schema 门禁?',
            sublabel: 'flow / sketch',
            shape: 'diamond',
            color: 'orange',
            state: 'doing',
            group: 'ingress',
            targetTab: 'gate-detail',
          },
        ],
        edges: [
          { from: 'req', to: 'gate', label: '校验' },
        ],
      },
    ],
  };

  const step2State = {
    ...step1State,
    badge: '已完成',
    badgeTone: 'success',
    blocks: [
      {
        id: 'flow-main',
        type: 'flow',
        direction: 'LR',
        label: '请求链路与门禁验证拓扑',
        groups: [
          { id: 'ingress', label: '入口与判定', color: 'blue' },
          { id: 'render', label: '自动拓扑渲染', color: 'green' },
        ],
        nodes: [
          {
            id: 'req',
            label: '网关接入',
            sub: 'POST /deliver',
            shape: 'ellipse',
            color: 'teal',
            state: 'done',
            group: 'ingress',
          },
          {
            id: 'gate',
            label: 'Schema 门禁?',
            sublabel: 'flow / sketch',
            shape: 'diamond',
            color: 'blue',
            state: 'done',
            group: 'ingress',
            targetTab: 'gate-detail',
          },
          {
            id: 'topo',
            label: '分层自动布局',
            sublabel: 'groups + ports',
            shape: 'rect',
            color: 'violet',
            state: 'done',
            group: 'render',
          },
          {
            id: 'export',
            label: 'SVG / PNG / 视频',
            sub: '0 FPS idle',
            shape: 'ellipse',
            color: 'green',
            state: 'done',
            group: 'render',
          },
          {
            id: 'retry',
            label: '超时降级回流',
            shape: 'rect',
            color: 'pink',
            state: 'todo',
          },
        ],
        edges: [
          { from: 'req', to: 'gate', label: '校验' },
          { from: 'gate', to: 'topo', label: '通过', tone: 'success' },
          { from: 'topo', to: 'export', label: '渲染', color: 'green' },
          { from: 'gate', to: 'retry', label: '异常', dashed: true, color: 'red' },
          { from: 'retry', to: 'req', label: '重试', dashed: true },
        ],
      },
      {
        id: 'detail-tabs',
        type: 'tabs',
        defaultTab: 'summary',
        tabs: [
          {
            id: 'summary',
            label: '交付说明',
            blocks: [{ id: 'c1', type: 'callout', title: '零手动坐标自动排版已生效', tone: 'success' }],
          },
          {
            id: 'gate-detail',
            label: '门禁详情',
            blocks: [{ id: 'c2', type: 'callout', title: '点击菱形节点可跳转此页签', tone: 'accent' }],
          },
        ],
      },
    ],
  };

  const deoverlapState = {
    title: 'Sketch 严重重叠兜底修复验收',
    surface: 'whiteboard',
    inkStyle: 'clean',
    badge: '自动解叠',
    badgeTone: 'warning',
    blocks: [DIRTY_32A462B9_RAW],
  };

  const canvases = [{ id: 'default', name: 'Dev', createdAt: 1700000000000 }];
  const makePkg = (id: string, artifactId: string, title: string) => ({
    manifest: {
      id,
      name: title,
      version: '0.1.0',
      description: title,
      renderer: 'schema',
      defaultSize: { width: 680, height: 640 },
      sources: [],
      permissions: { network: [] },
      artifact: {
        artifactId,
        kind: 'rich',
        version: 2,
        pinned: false,
      },
    },
    files: {},
  });

  const customWidgets = [
    makePkg(flowWidgetId, flowArtifactId, 'Drawcast 自动拓扑白板'),
    makePkg(deoverlapWidgetId, deoverlapArtifactId, 'Sketch 严重重叠兜底'),
  ];

  const layoutsByCanvas = {
    default: [
      {
        canvasId: 'default',
        widgetId: flowWidgetId,
        x: 44,
        y: 44,
        w: 760,
        h: 560,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: deoverlapWidgetId,
        x: 840,
        y: 44,
        w: 560,
        h: 620,
        visible: true,
        zIndex: 3,
        pinned: false,
      },
    ],
  };

  const states = {
    [flowWidgetId]: step2State,
    [deoverlapWidgetId]: deoverlapState,
  };

  const richHistory = {
    [flowArtifactId]: {
      artifactId: flowArtifactId,
      widgetId: flowWidgetId,
      steps: [
        {
          seq: 1,
          ts: 1000,
          note: 'Step 1: 网关接入与门禁判定',
          addedBlockIds: ['flow-main'],
          addedShapeIds: ['req', 'gate'],
          state: step1State,
        },
        {
          seq: 2,
          ts: 2000,
          note: 'Step 2: 补全分组渲染、回流拓扑与导出能力',
          addedBlockIds: ['flow-main', 'detail-tabs'],
          addedShapeIds: ['topo', 'export', 'retry'],
          state: step2State,
        },
      ],
    },
  };

  return {
    flowWidgetId,
    flowArtifactId,
    deoverlapWidgetId,
    canvases,
    customWidgets,
    layoutsByCanvas,
    states,
    richHistory,
  };
}

describe('L3: Issue #417 Drawcast Flow Whiteboard & Sketch De-overlap Browser E2E', () => {
  browserIt(
    'renders flow/diagram whiteboard in dark & light themes with clean/hand toggle, replay & 0 FPS idle, and de-overlaps observer-acp-32a462b9 cleanly',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue417Fixture();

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
              await sleep(800);
            };

            const inspectPage = async () =>
              page.evalJson<{
                theme: string | null;
                flowSurface: string | null;
                flowStyle: string | null;
                flowSettled: string | null;
                groupCount: number;
                ellipseCount: number;
                diamondCount: number;
                firstNodeRoughD: string;
                perBlockStyleToggleCount: number;
                flowOverlapCount: number;
                groupContainmentOk: boolean;
                deoverlapRectCount: number;
                deoverlapMinGapY: number;
                deoverlapOverlapCount: number;
                runningAnimations: number;
                activeTabId: string | null;
              }>(`(() => {
                const flowCard = document.querySelector('[data-widget-id="${fixture.flowWidgetId}"]');
                const flowBlock = flowCard?.querySelector('[data-testid="schema-flow"]');
                const flowNodes = Array.from(flowCard?.querySelectorAll('[data-testid="schema-flow-node"]') ?? []);
                const nodeRects = flowNodes.map((el) => {
                  const box = el.querySelector('.schema-flow-node-box') ?? el;
                  const r = box.getBoundingClientRect();
                  return { id: el.getAttribute('data-node-id') || '', left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                });

                let flowOverlapCount = 0;
                for (let i = 0; i < nodeRects.length; i += 1) {
                  for (let j = i + 1; j < nodeRects.length; j += 1) {
                    const ix = Math.max(0, Math.min(nodeRects[i].right, nodeRects[j].right) - Math.max(nodeRects[i].left, nodeRects[j].left));
                    const iy = Math.max(0, Math.min(nodeRects[i].bottom, nodeRects[j].bottom) - Math.max(nodeRects[i].top, nodeRects[j].top));
                    if (ix * iy > 4) flowOverlapCount += 1;
                  }
                }

                const groups = Array.from(flowCard?.querySelectorAll('[data-testid="schema-flow-group"]') ?? []);
                const groupContainmentOk = groups.every((g) => {
                  const gr = g.getBoundingClientRect();
                  return gr.width > 40 && gr.height > 40;
                });

                const deCard = document.querySelector('[data-widget-id="${fixture.deoverlapWidgetId}"]');
                const deRectEls = Array.from(
                  deCard?.querySelectorAll('[data-testid="schema-sketch-shape"][data-shape-kind="rect"]') ?? [],
                );
                const deBoxes = deRectEls.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
                let deoverlapOverlapCount = 0;
                let deoverlapMinGapY = Infinity;
                for (let i = 0; i < deBoxes.length; i += 1) {
                  for (let j = i + 1; j < deBoxes.length; j += 1) {
                    const ix = Math.max(0, Math.min(deBoxes[i].right, deBoxes[j].right) - Math.max(deBoxes[i].left, deBoxes[j].left));
                    const iy = Math.max(0, Math.min(deBoxes[i].bottom, deBoxes[j].bottom) - Math.max(deBoxes[i].top, deBoxes[j].top));
                    if (ix * iy > 2) deoverlapOverlapCount += 1;
                  }
                  if (i > 0) {
                    deoverlapMinGapY = Math.min(deoverlapMinGapY, deBoxes[i].top - deBoxes[i - 1].bottom);
                  }
                }

                const activeTab = flowCard?.querySelector('[data-active-tab-id]')?.getAttribute('data-active-tab-id') ?? null;
                return {
                  theme: document.documentElement.getAttribute('data-theme'),
                  flowSurface: flowBlock?.getAttribute('data-flow-surface') ?? null,
                  flowStyle: flowBlock?.getAttribute('data-flow-style') ?? null,
                  flowSettled: flowBlock?.getAttribute('data-flow-settled') ?? null,
                  groupCount: groups.length,
                  ellipseCount: flowCard?.querySelectorAll('[data-shape="ellipse"]').length ?? 0,
                  diamondCount: flowCard?.querySelectorAll('[data-shape="diamond"]').length ?? 0,
                  firstNodeRoughD: flowNodes[0]?.querySelector('.schema-flow-node-rough-stroke')?.getAttribute('d') ?? '',
                  perBlockStyleToggleCount: flowBlock?.querySelectorAll('[data-testid="flow-style-clean-btn"]').length ?? 0,
                  flowOverlapCount,
                  groupContainmentOk,
                  deoverlapRectCount: deBoxes.length,
                  deoverlapMinGapY: Number.isFinite(deoverlapMinGapY) ? Math.round(deoverlapMinGapY) : 0,
                  deoverlapOverlapCount,
                  runningAnimations: document.getAnimations().filter((a) => a.playState === 'running').length,
                  activeTabId: activeTab,
                };
              })()`);

            // 1. Dark theme (hand mode) + capture dual whiteboard screenshot
            await seedAndLoadTheme('obsidian');
            const darkHand = await inspectPage();
            expect(darkHand.flowSurface).toBe('whiteboard');
            expect(darkHand.flowStyle).toBe('hand');
            expect(darkHand.groupCount).toBe(2);
            expect(darkHand.ellipseCount).toBe(2);
            expect(darkHand.diamondCount).toBe(1);
            expect(darkHand.perBlockStyleToggleCount).toBe(0);
            expect(darkHand.flowOverlapCount).toBe(0);
            expect(darkHand.groupContainmentOk).toBe(true);
            expect(darkHand.deoverlapRectCount).toBe(4);
            expect(darkHand.deoverlapOverlapCount).toBe(0);
            expect(darkHand.deoverlapMinGapY).toBeGreaterThanOrEqual(8);
            expect(darkHand.flowSettled).toBe('true');
            expect(darkHand.runningAnimations).toBe(0);
            await maybeCaptureScreenshot(page.cdp, 'issue-417-flow-and-deoverlap-dark-hand.png');

            // 2. Toggle topbar clean <-> hand & verify rough.js geometry switches cleanly + click diamond node to switch tab
            await page.evalJson(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.flowWidgetId}"]');
              card?.querySelector('[data-testid="sketch-style-clean-btn"]')?.click();
              card?.querySelector('[data-node-id="gate"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
              return true;
            })()`);
            await sleep(200);
            const darkClean = await inspectPage();
            expect(darkClean.flowStyle).toBe('clean');
            expect(darkClean.firstNodeRoughD).not.toBe(darkHand.firstNodeRoughD);
            expect(darkClean.activeTabId).toBe('gate-detail');
            expect(darkClean.runningAnimations).toBe(0);
            await maybeCaptureScreenshot(page.cdp, 'issue-417-flow-dark-clean.png');

            // 3. Verify step replay triggers single-shot flow animation and settles back to 0 FPS
            await page.evalJson(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.flowWidgetId}"]');
              card?.querySelector('[data-testid="rich-replay-play-btn"]')?.click();
              return true;
            })()`);
            await sleep(1600);
            const afterReplay = await inspectPage();
            expect(afterReplay.runningAnimations).toBe(0);

            // 4. Switch to light (`paper`) theme and capture light whiteboard screenshot
            await seedAndLoadTheme('paper');
            const lightHand = await inspectPage();
            expect(lightHand.theme).toBe('paper');
            expect(lightHand.flowSurface).toBe('whiteboard');
            expect(lightHand.flowOverlapCount).toBe(0);
            expect(lightHand.deoverlapOverlapCount).toBe(0);
            expect(lightHand.runningAnimations).toBe(0);
            await maybeCaptureScreenshot(page.cdp, 'issue-417-flow-and-deoverlap-light-hand.png');

            // 5. Verify SVG / PNG export on flow whiteboard without errors (while still on Pulse Hub page)
            const exportRes = await page.evalJson<{
              svgName: string;
              svgLen: number;
              pngName: string;
              pngSize: number;
            }>(`(async () => {
              const downloads = [];
              const blobMap = new Map();
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              const origClick = HTMLAnchorElement.prototype.click;
              URL.createObjectURL = (blob) => {
                const url = origCreateObjectURL(blob);
                if (blob instanceof Blob) blobMap.set(url, blob);
                return url;
              };
              HTMLAnchorElement.prototype.click = function () {
                if (this.download) {
                  downloads.push({ name: this.download, blob: blobMap.get(this.href) ?? null });
                }
              };
              try {
                const card = document.querySelector('[data-widget-id="${fixture.flowWidgetId}"]');
                card?.querySelector('[data-testid="flow-export-svg-btn"]')?.click();
                card?.querySelector('[data-testid="flow-export-png-btn"]')?.click();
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
                pngName: pngItem?.name ?? '',
                pngSize: pngItem?.blob?.size ?? 0,
              };
            })()`);
            expect(exportRes.svgName.endsWith('.svg')).toBe(true);
            expect(exportRes.svgLen).toBeGreaterThan(500);
            expect(exportRes.pngName.endsWith('.png')).toBe(true);
            expect(exportRes.pngSize).toBeGreaterThan(800);

            expect(page.errors).toEqual([]);

            // 6. Optional before-vs-after visual proof for observer-acp-32a462b9 when capturing PR evidence
            if (CAPTURE_SCREENSHOTS) {
              const deoverlapped = normalizeSketchBlock(DIRTY_32A462B9_RAW);
              const beforeShapes = DIRTY_32A462B9_RAW.shapes.filter((s) => s.kind === 'rect');
              const afterShapes = deoverlapped.shapes
                .filter((s) => s.kind === 'rect')
                .map((s) => ({ ...s, box: resolveShapeBox(s, deoverlapped.width) }));
              const palette = {
                blue: ['#60a5fa', 'rgba(96,165,250,0.16)'],
                teal: ['#2dd4bf', 'rgba(45,212,191,0.16)'],
                orange: ['#fb923c', 'rgba(251,146,60,0.16)'],
                red: ['#fb7185', 'rgba(251,113,133,0.16)'],
              } as Record<string, [string, string]>;
              const renderBox = (
                s: { id: string; label?: string; text?: string; color?: string },
                x: number,
                y: number,
                w: number,
                h: number,
              ) => {
                const [ink, fill] = palette[s.color ?? 'blue'] ?? palette.blue;
                const bodyLines = wrapSketchText(s.text ?? '', w - 24, 12);
                const tspans = bodyLines
                  .slice(0, 3)
                  .map(
                    (line, idx) =>
                      `<tspan x="${x + 12}" y="${y + 42 + idx * 16}">${line}</tspan>`,
                  )
                  .join('');
                return `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${ink}" stroke-width="1.6"/><text x="${x + 12}" y="${y + 22}" fill="${ink}" font-size="12" font-weight="600">${s.label ?? s.id}</text><text fill="#e2e8f0" font-size="12">${tspans}</text></g>`;
              };
              const beforeSvg = `<svg width="560" height="${deoverlapped.height}" viewBox="0 0 560 ${deoverlapped.height}">${beforeShapes.map((s) => renderBox(s, s.x - 160, s.y, s.w, s.h)).join('')}</svg>`;
              const afterSvg = `<svg width="560" height="${deoverlapped.height}" viewBox="0 0 560 ${deoverlapped.height}">${afterShapes.map((s) => renderBox(s, s.box.x - 160, s.box.y, s.box.w, s.box.h)).join('')}</svg>`;
              const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#0f1117;color:#f1f5f9;font-family:-apple-system,sans-serif;display:grid;grid-template-columns:1fr 1fr;gap:20px;">
                <div style="border:1px solid #fb7185;border-radius:12px;padding:16px;background:#161922;">
                  <div style="font-size:15px;font-weight:700;color:#fb7185;margin-bottom:8px;">BEFORE (observer-acp-32a462b9 原始脏数据)</div>
                  <div style="font-size:12px;color:#94a3b8;margin-bottom:12px;">4 框同处 x=270 (y=110/122/136/148)，交叠 57%~86% 无法阅读</div>
                  ${beforeSvg}
                </div>
                <div style="border:1px solid #34d399;border-radius:12px;padding:16px;background:#161922;">
                  <div style="font-size:15px;font-weight:700;color:#34d399;margin-bottom:8px;">AFTER (Issue #417 sketch(layout: "free") 确定性解叠兜底)</div>
                  <div style="font-size:12px;color:#94a3b8;margin-bottom:12px;">同级交叠 >=25% 自动顺延 +16px，viewBox 扩高至 ${deoverlapped.height}px</div>
                  ${afterSvg}
                </div>
              </body></html>`;
              await page.navigate(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, {
                waitAfterLoadMs: 250,
              });
              await maybeCaptureScreenshot(page.cdp, 'issue-417-deoverlap-before-after.png');
            }
          },
          { viewport: { width: 1440, height: 860, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
