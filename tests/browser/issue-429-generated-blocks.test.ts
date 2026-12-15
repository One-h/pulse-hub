import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function captureScreenshot(
  page: Parameters<Parameters<typeof withHeadlessPage>[0]>[0],
  filename: string,
): Promise<void> {
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', { format: 'png' })) as {
    data?: string;
  };
  if (result?.data) {
    fs.writeFileSync(path.join(outDir, filename), Buffer.from(result.data, 'base64'));
  }
}

describe('L3: Issue #429 Generated @contracts Blocks, Unknown Placeholder & Graph Rich Nodes Browser E2E', () => {
  browserIt(
    'renders all 18 generated RichBlock types, localized Unknown block with Copy JSON, Graph Rich nodes, and semantic zoom titles with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            const unknownBlockPayload = {
              type: 'future_quantum_matrix',
              id: 'unk-429',
              version: 3,
              metrics: [42, 99],
            };

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Issue 429 QA', sortOrder: 0 }],
              packages: [
                {
                  manifest: {
                    schemaVersion: '1.0',
                    id: 'com.pulsehub.artifact.all-18-blocks',
                    name: '全部 18 种生成积木块验收',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 660, h: 860 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'rich',
                      artifactId: 'all-18-blocks',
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
                    id: 'com.pulsehub.artifact.graph-rich-429',
                    name: 'Graph Rich 节点验收图谱',
                    version: '0.1.0',
                    author: 'acp:canvas_graph_patch',
                    renderer: 'schema',
                    defaultSize: { w: 580, h: 520 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'graph',
                      artifactId: 'graph-rich-429',
                      version: 1,
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: 'export function render() { return false; }',
                  viewHtml: null,
                },
              ],
              states: {
                'com.pulsehub.artifact.all-18-blocks': {
                  title: '全部 18 种积木块 + Unknown 占位块',
                  subtitle: '@contracts 强类型直出 · 零渲染侧容错归一化',
                  badge: 'Schema-First',
                  badgeTone: 'success',
                  blocks: [
                    unknownBlockPayload,
                    {
                      type: 'row',
                      children: [
                        { type: 'kpi', label: 'P95 延迟', value: '18', unit: 'ms', delta: '-24%', tone: 'success' },
                        { type: 'progress', label: '测试覆盖率', value: 94, max: 100, tone: 'accent' },
                      ],
                    },
                    {
                      type: 'grid',
                      columns: 2,
                      children: [
                        { type: 'sparkline', label: '吞吐趋势', values: [12, 16, 15, 22, 28], variant: 'area', tone: 'accent' },
                        {
                          type: 'status_grid',
                          label: '契约检查',
                          columns: 2,
                          items: [
                            { label: 'types:dup', status: 'healthy', detail: 'OK' },
                            { label: 'deps', status: 'running', detail: '0 cycles' },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'callout',
                      title: 'Schema-First 契约生效',
                      detail: '后端写入边界已完成统一归一化，前端直接按生成的 `RichBlock` 联合类型渲染。',
                      badge: 'K2',
                      tone: 'accent',
                    },
                    {
                      type: 'tabs',
                      defaultTab: 'tab-viz',
                      tabs: [
                        {
                          id: 'tab-viz',
                          label: '图表与清单',
                          blocks: [
                            {
                              type: 'bar_chart',
                              label: '构建耗时对照',
                              unit: 'ms',
                              items: [
                                { label: 'SchemaCard', value: 14, compareValue: 26 },
                                { label: 'RichNode', value: 19, compareValue: 30 },
                              ],
                            },
                            {
                              type: 'table',
                              label: '模块校验矩阵',
                              columns: [
                                { key: 'module', label: '模块' },
                                { key: 'status', label: '状态' },
                              ],
                              rows: [
                                ['schemaBlocks.ts', { text: '已精简', badge: true, tone: 'success' }],
                                ['sketchTypes.ts', { text: '已删除', badge: true, tone: 'accent' }],
                              ],
                            },
                            {
                              type: 'checklist',
                              label: '验收项',
                              items: [
                                { id: 'chk-1', label: '删除渲染侧 normalize* 函数', checked: true },
                                { id: 'chk-2', label: '落地 Unknown 占位块 + 复制 JSON', checked: true },
                              ],
                            },
                            {
                              type: 'timeline',
                              label: '迁移里程碑',
                              compact: true,
                              items: [
                                { title: '#426 后端 RichBlock 强类型合入', status: 'done', time: '已完成' },
                                { title: '#429 前端改用生成类型', status: 'active', time: '验收中' },
                              ],
                            },
                            {
                              type: 'log',
                              label: '检查输出',
                              entries: [{ time: '12:00', level: 'info', message: '18/18 blocks rendered via @contracts' }],
                            },
                            {
                              type: 'flow',
                              label: '契约生成链路',
                              direction: 'LR',
                              nodes: [
                                { id: 'r', label: 'Rust RichBlock', state: 'done' },
                                { id: 't', label: '@contracts TS', state: 'doing' },
                              ],
                              edges: [{ from: 'r', to: 't', label: 'schema-export' }],
                            },
                            {
                              type: 'sketch',
                              title: '白板图元验证',
                              layout: 'stack',
                              width: 480,
                              shapes: [
                                { id: 'sk-1', kind: 'rect', label: 'Frontend', text: 'Zero local block interfaces', color: 'blue', fill: true },
                              ],
                            },
                            {
                              type: 'media_compare',
                              label: '像素对比',
                              mode: 'slider',
                              before: { src: SAMPLE_PNG, label: 'Before' },
                              after: { src: SAMPLE_PNG, label: 'After' },
                            },
                            {
                              type: 'image',
                              src: SAMPLE_PNG,
                              alt: 'Verification pixel',
                              caption: 'Image block ok',
                            },
                            {
                              type: 'markdown',
                              content: '**Markdown 块** 与所有 17 个兄弟积木块在同一视口完成验收。',
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                'com.pulsehub.artifact.graph-rich-429': {
                  title: 'Graph Rich 节点验收图谱',
                  subtitle: 'Generated RichBlock inside Graph Node',
                  badge: 'GRAPH',
                  badgeTone: 'accent',
                  graph: {
                    artifactId: 'graph-rich-429',
                    activeBranchId: 'main',
                    branches: [
                      {
                        branchId: 'main',
                        title: 'main',
                        sourceSessionId: 'acp-rich-429',
                        createdAt: 1700000000000,
                      },
                    ],
                    opsByBranch: {
                      main: [
                        {
                          seq: 1,
                          branchId: 'main',
                          ts: 1700000001000,
                          op: {
                            op: 'add_node',
                            id: 'n-rich',
                            title: '契约收敛节点',
                            summary: '嵌入 KPI + Callout 积木块',
                            status: 'verified',
                            blocks: [
                              { type: 'kpi', label: '重复类型', value: 0, tone: 'success' },
                              { type: 'callout', title: '零容错残留', detail: 'Graph 节点直接消费 RichBlock', tone: 'accent' },
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.all-18-blocks',
                    x: 40,
                    y: 78,
                    w: 660,
                    h: 820,
                    visible: true,
                    zIndex: 1,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.graph-rich-429',
                    x: 730,
                    y: 78,
                    w: 560,
                    h: 500,
                    visible: true,
                    zIndex: 2,
                    pinned: false,
                  },
                ],
              },
            };

            await page.evalJson(
              `(() => {
                const seed = ${JSON.stringify(seedPayload)};
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
                return true;
              })()`,
            );

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const blocksCheck = await page.evalJson<{
              hasKpi: boolean;
              hasProgress: boolean;
              hasSparkline: boolean;
              hasBarChart: boolean;
              hasStatusGrid: boolean;
              hasTable: boolean;
              hasChecklist: boolean;
              hasTimeline: boolean;
              hasLog: boolean;
              hasCallout: boolean;
              hasFlow: boolean;
              hasSketch: boolean;
              hasMediaCompare: boolean;
              hasImage: boolean;
              hasMarkdown: boolean;
              hasRow: boolean;
              hasGrid: boolean;
              hasTabs: boolean;
              unknownType: string | null;
              unknownTitle: string;
              graphRichNodeExists: boolean;
            }>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.all-18-blocks"]');
                const unknown = card?.querySelector('[data-testid="schema-unknown-block"]');
                const graphCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.graph-rich-429"]');
                return {
                  hasKpi: Boolean(card?.querySelector('.schema-kpi-block')),
                  hasProgress: Boolean(card?.querySelector('.schema-progress-block')),
                  hasSparkline: Boolean(card?.querySelector('.schema-sparkline-block')),
                  hasBarChart: Boolean(card?.querySelector('[data-testid="schema-bar-chart"]')),
                  hasStatusGrid: Boolean(card?.querySelector('.schema-status-grid-block')),
                  hasTable: Boolean(card?.querySelector('.schema-table-block')),
                  hasChecklist: Boolean(card?.querySelector('.schema-checklist-block')),
                  hasTimeline: Boolean(card?.querySelector('[data-testid="schema-timeline"]')),
                  hasLog: Boolean(card?.querySelector('.schema-log-block')),
                  hasCallout: Boolean(card?.querySelector('[data-testid="schema-callout"]')),
                  hasFlow: Boolean(card?.querySelector('[data-testid="schema-flow-svg"]')),
                  hasSketch: Boolean(card?.querySelector('[data-testid="schema-sketch-svg"]')),
                  hasMediaCompare: Boolean(card?.querySelector('[data-testid="schema-media-compare"]')),
                  hasImage: Boolean(card?.querySelector('.schema-image-wrap img')),
                  hasMarkdown: Boolean(card?.querySelector('.schema-markdown-block')),
                  hasRow: Boolean(card?.querySelector('.schema-row-block')),
                  hasGrid: Boolean(card?.querySelector('.schema-grid-block')),
                  hasTabs: Boolean(card?.querySelector('.schema-tabs-block')),
                  unknownType: unknown?.getAttribute('data-unknown-type') ?? null,
                  unknownTitle: (unknown?.querySelector('.schema-unknown-title')?.textContent ?? '').trim(),
                  graphRichNodeExists: Boolean(graphCard?.querySelector('[data-testid="graph-node-blocks-n-rich"]')),
                };
              })()`,
            );

            expect(blocksCheck.hasKpi).toBe(true);
            expect(blocksCheck.hasProgress).toBe(true);
            expect(blocksCheck.hasSparkline).toBe(true);
            expect(blocksCheck.hasBarChart).toBe(true);
            expect(blocksCheck.hasStatusGrid).toBe(true);
            expect(blocksCheck.hasTable).toBe(true);
            expect(blocksCheck.hasChecklist).toBe(true);
            expect(blocksCheck.hasTimeline).toBe(true);
            expect(blocksCheck.hasLog).toBe(true);
            expect(blocksCheck.hasCallout).toBe(true);
            expect(blocksCheck.hasFlow).toBe(true);
            expect(blocksCheck.hasSketch).toBe(true);
            expect(blocksCheck.hasMediaCompare).toBe(true);
            expect(blocksCheck.hasImage).toBe(true);
            expect(blocksCheck.hasMarkdown).toBe(true);
            expect(blocksCheck.hasRow).toBe(true);
            expect(blocksCheck.hasGrid).toBe(true);
            expect(blocksCheck.hasTabs).toBe(true);
            expect(blocksCheck.unknownType).toBe('future_quantum_matrix');
            expect(blocksCheck.unknownTitle).toContain('future_quantum_matrix');
            expect(blocksCheck.graphRichNodeExists).toBe(true);

            // Verify clicking "Copy raw JSON" captures the exact JSON object and updates button label
            const copyResult = await page.evalJson<{
              copiedText: string;
              buttonLabelAfter: string;
            }>(
              `(async () => {
                let captured = '';
                Object.defineProperty(navigator, 'clipboard', {
                  configurable: true,
                  value: {
                    writeText: async (text) => {
                      captured = text;
                    },
                  },
                });
                const btn = document.querySelector('[data-testid="schema-unknown-copy-json"]');
                btn.click();
                await new Promise((r) => setTimeout(r, 80));
                return {
                  copiedText: captured,
                  buttonLabelAfter: (btn.textContent || '').trim(),
                };
              })()`,
            );

            expect(JSON.parse(copyResult.copiedText)).toEqual(unknownBlockPayload);
            expect(copyResult.buttonLabelAfter.length).toBeGreaterThan(0);

            await captureScreenshot(page, 'issue-429-blocks-and-unknown.png');

            // Verify Semantic Zoom summary titles after zooming out
            await page.evalJson(
              `(async () => {
                const btn = document.querySelector('[data-testid="canvas-zoom-out-btn"]');
                for (let i = 0; i < 7; i += 1) {
                  btn.click();
                  await new Promise((r) => setTimeout(r, 70));
                }
              })()`,
            );
            await sleep(240);

            const semanticTitles = await page.evalJson<{
              lod: string | null;
              titles: string[];
            }>(
              `(() => ({
                lod: document.querySelector('.hybrid-canvas-root')?.getAttribute('data-zoom-lod') ?? null,
                titles: Array.from(document.querySelectorAll('[data-testid="semantic-card-title"]')).map((el) => (el.textContent || '').trim()),
              }))()`,
            );
            expect(semanticTitles.lod).not.toBe('detail');
            expect(semanticTitles.titles.length).toBeGreaterThanOrEqual(2);

            await captureScreenshot(page, 'issue-429-semantic-zoom.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 960 } },
        );
      });
    },
    35000,
  );
});
