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

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_447_SCREENSHOTS === '1';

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

const OBSERVER_74CFEC10_HYPOTHESIS_SKETCH = {
  type: 'sketch' as const,
  id: 'hypothesis-shift-sketch',
  columns: 2,
  layout: 'free' as const,
  shapes: [
    {
      id: 'old-hyp-router',
      kind: 'rect' as const,
      label: '旧假设（已推翻）',
      text: '路由器配置异常或上游网络故障导致断网',
      color: 'gray' as const,
      fill: true,
    },
    {
      id: 'new-hyp-local',
      kind: 'rect' as const,
      label: '新方向（本机隔离）',
      text: '1. 本地 IP 冲突 / 网络栈状态损坏\\n2. Wi-Fi 驱动/芯片静默丢包（WoW 切换吻合恢复时间）\\n3. utun 虚拟网卡路由劫持/环路或资源耗尽',
      color: 'teal' as const,
      fill: true,
    },
  ],
  style: 'clean' as const,
};

function buildIssue447Fixture() {
  const observerWidgetId = 'com.pulsehub.artifact.observer-acp-74cfec10';
  const deoverlapWidgetId = 'com.pulsehub.artifact.issue-447-free-deoverlap';

  const makePkg = (id: string, artifactId: string, title: string) => ({
    manifest: {
      id,
      name: title,
      version: '0.1.0',
      description: title,
      renderer: 'schema',
      defaultSize: { width: 660, height: 620 },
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

  const observerState = {
    title: '断网排查终结 · 单客户端 802.11 下行单播假死',
    subtitle: 'observer-acp-74cfec10 原始脏卡 JSON 回归验收',
    surface: 'whiteboard',
    inkStyle: 'clean',
    badge: '已收敛',
    badgeTone: 'success',
    blocks: [
      OBSERVER_74CFEC10_HYPOTHESIS_SKETCH,
      {
        type: 'flow',
        id: 'triage-flow-447',
        direction: 'LR',
        label: '排查收敛链路（Flow 换行校验）',
        nodes: [
          {
            id: 'capture',
            label: '1. 抓包定位\\n2. 确认单播假死',
            sub: 'tcpdump\\nARP/ICMP',
            shape: 'rect',
            color: 'blue',
            state: 'done',
          },
          {
            id: 'isolate',
            label: '本机网络栈隔离',
            sub: 'utun / Wi-Fi',
            shape: 'ellipse',
            color: 'teal',
            state: 'done',
          },
        ],
        edges: [{ from: 'capture', to: 'isolate', label: '验证' }],
      },
    ],
  };

  const deoverlapState = {
    title: 'Free 同起点大小卡强制解叠 + 合法分区保持嵌套',
    subtitle: 'isImplicitContainerBox 语义感知验证',
    surface: 'whiteboard',
    inkStyle: 'clean',
    badge: '几何门禁',
    badgeTone: 'accent',
    blocks: [
      {
        type: 'sketch',
        id: 'free-same-origin-and-zone',
        layout: 'free',
        width: 540,
        height: 440,
        shapes: [
          {
            id: 'small-card',
            kind: 'rect',
            x: 16,
            y: 16,
            w: 240,
            h: 72,
            label: '同起点小卡',
            text: '16,16 起点 · 两者均有正文',
            color: 'gray',
            fill: true,
          },
          {
            id: 'large-card',
            kind: 'rect',
            x: 16,
            y: 16,
            w: 320,
            h: 132,
            label: '同起点大卡',
            text: '必须强制下移解叠，严禁把小卡当成子元素',
            color: 'teal',
            fill: true,
          },
          {
            id: 'valid-zone',
            kind: 'rect',
            x: 16,
            y: 260,
            w: 480,
            h: 140,
            label: '合法分区容器（无正文 + 内缩留白）',
            color: 'blue',
            dashed: true,
          },
          {
            id: 'zone-child',
            kind: 'rect',
            x: 34,
            y: 302,
            w: 220,
            h: 74,
            label: '子模块',
            text: '保持嵌套在分区框内',
            color: 'green',
            fill: true,
          },
        ],
      },
    ],
  };

  return {
    observerWidgetId,
    deoverlapWidgetId,
    canvases: [{ id: 'default', name: 'Dev', createdAt: 1700000000000 }],
    customWidgets: [
      makePkg(observerWidgetId, 'observer-acp-74cfec10', 'observer-acp-74cfec10'),
      makePkg(deoverlapWidgetId, 'issue-447-free-deoverlap', 'issue-447-free-deoverlap'),
    ],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId: observerWidgetId,
          x: 40,
          y: 40,
          w: 680,
          h: 640,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: deoverlapWidgetId,
          x: 750,
          y: 40,
          w: 620,
          h: 640,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
      ],
    },
    states: {
      [observerWidgetId]: observerState,
      [deoverlapWidgetId]: deoverlapState,
    },
  };
}

describe('L3: Issue #447 Sketch Auto-Stack, Same-Origin De-overlap & Literal \\n Browser E2E', () => {
  browserIt(
    'renders observer-acp-74cfec10 hypothesis-shift-sketch as 2-column non-overlapping stack with 3-line breaks and de-overlaps same-origin free cards at 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue447Fixture();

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
              await sleep(800);
            };

            const inspectPage = () =>
              page.evalJson<{
                sketchLayoutAttr: string | null;
                oldBox: { x: number; y: number; width: number; height: number } | null;
                newBox: { x: number; y: number; width: number; height: number } | null;
                hypothesisOverlap: number;
                newHypLines: string[];
                hasLiteralNewlineInCards: boolean;
                flowNodeLines: string[];
                smallFreeBox: { x: number; y: number; width: number; height: number } | null;
                largeFreeBox: { x: number; y: number; width: number; height: number } | null;
                freePairOverlap: number;
                childInsideValidZone: boolean;
                runningAnimations: number;
              }>(`(() => {
                const observerCard = document.querySelector('[data-widget-id="${fixture.observerWidgetId}"]');
                const deoverlapCard = document.querySelector('[data-widget-id="${fixture.deoverlapWidgetId}"]');
                const sketchBlock = observerCard?.querySelector('[data-testid="schema-sketch"]');
                const sketchLayoutAttr = sketchBlock?.getAttribute('data-sketch-layout') ?? null;

                const boxOf = (root, shapeId) => {
                  const el = root?.querySelector('[data-shape-id="' + shapeId + '"] .schema-sketch-stroke-path')
                    ?? root?.querySelector('[data-shape-id="' + shapeId + '"]');
                  if (!el) return null;
                  const r = el.getBoundingClientRect();
                  return { x: r.left, y: r.top, width: r.width, height: r.height };
                };
                const overlap = (a, b) => {
                  if (!a || !b) return -1;
                  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
                  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
                  return ix * iy;
                };

                const oldBox = boxOf(observerCard, 'old-hyp-router');
                const newBox = boxOf(observerCard, 'new-hyp-local');
                const newHypLines = Array.from(
                  observerCard?.querySelectorAll('[data-shape-id="new-hyp-local"] .schema-sketch-text tspan') ?? [],
                ).map((t) => (t.textContent ?? '').trim());

                const flowNodeLines = Array.from(
                  observerCard?.querySelectorAll('[data-node-id="capture"] text tspan') ?? [],
                ).map((t) => (t.textContent ?? '').trim());

                const observerText = observerCard?.textContent ?? '';
                const hasLiteralNewlineInCards = observerText.includes('\\\\n2.') || observerText.includes('\\\\n3.') || observerText.includes('\\\\n');

                const smallFreeBox = boxOf(deoverlapCard, 'small-card');
                const largeFreeBox = boxOf(deoverlapCard, 'large-card');
                const zoneBox = boxOf(deoverlapCard, 'valid-zone');
                const zoneChildBox = boxOf(deoverlapCard, 'zone-child');
                const childInsideValidZone = Boolean(
                  zoneBox &&
                  zoneChildBox &&
                  zoneChildBox.x >= zoneBox.x + 2 &&
                  zoneChildBox.y >= zoneBox.y + 8 &&
                  zoneChildBox.x + zoneChildBox.width <= zoneBox.x + zoneBox.width - 2 &&
                  zoneChildBox.y + zoneChildBox.height <= zoneBox.y + zoneBox.height - 2
                );

                return {
                  sketchLayoutAttr,
                  oldBox,
                  newBox,
                  hypothesisOverlap: overlap(oldBox, newBox),
                  newHypLines,
                  hasLiteralNewlineInCards,
                  flowNodeLines,
                  smallFreeBox,
                  largeFreeBox,
                  freePairOverlap: overlap(smallFreeBox, largeFreeBox),
                  childInsideValidZone,
                  runningAnimations: document.getAnimations().filter((a) => a.playState === 'running').length,
                };
              })()`);

            await seedAndLoadTheme('obsidian');
            const dark = await inspectPage();
            expect(dark.sketchLayoutAttr).toBe('stack');
            expect(dark.oldBox).not.toBeNull();
            expect(dark.newBox).not.toBeNull();
            expect(Math.abs(dark.oldBox!.y - dark.newBox!.y)).toBeLessThanOrEqual(2);
            expect(dark.oldBox!.x + dark.oldBox!.width).toBeLessThan(dark.newBox!.x);
            expect(dark.hypothesisOverlap).toBe(0);
            expect(dark.newHypLines.some((l) => l.startsWith('1.'))).toBe(true);
            expect(dark.newHypLines.some((l) => l.startsWith('2.'))).toBe(true);
            expect(dark.newHypLines.some((l) => l.startsWith('3.'))).toBe(true);
            expect(dark.hasLiteralNewlineInCards).toBe(false);
            expect(dark.flowNodeLines.some((l) => l.startsWith('1.'))).toBe(true);
            expect(dark.flowNodeLines.some((l) => l.startsWith('2.'))).toBe(true);
            expect(dark.freePairOverlap).toBe(0);
            expect(dark.largeFreeBox!.y).toBeGreaterThan(dark.smallFreeBox!.y + dark.smallFreeBox!.height);
            expect(dark.childInsideValidZone).toBe(true);
            expect(dark.runningAnimations).toBe(0);
            await maybeCaptureScreenshot(page.cdp, 'issue-447-observer-74cfec10-dark.png');

            await seedAndLoadTheme('paper');
            const light = await inspectPage();
            expect(light.sketchLayoutAttr).toBe('stack');
            expect(light.hypothesisOverlap).toBe(0);
            expect(light.freePairOverlap).toBe(0);
            expect(light.hasLiteralNewlineInCards).toBe(false);
            expect(light.childInsideValidZone).toBe(true);
            expect(light.runningAnimations).toBe(0);
            await maybeCaptureScreenshot(page.cdp, 'issue-447-observer-74cfec10-light.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 820, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
