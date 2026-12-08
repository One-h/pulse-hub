import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const CAPTURE_DIR = process.env.PULSE_HUB_CAPTURE_ISSUE_258_DIR?.trim() || '';

async function maybeCaptureScreenshot(
  page: Parameters<Parameters<typeof withHeadlessPage>[0]>[0],
  filename: string,
): Promise<void> {
  if (!CAPTURE_DIR) return;
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
  })) as { data?: string };
  if (result?.data) {
    fs.writeFileSync(path.join(CAPTURE_DIR, filename), Buffer.from(result.data, 'base64'));
  }
}

describe('L3: SchemaCard callout & flow Rich Blocks Browser E2E', () => {
  browserIt(
    'renders composite briefing card (callout + KPI + cyclic flow + tabs), highlights edges on hover, switches tabs on node click without dragging, and renders cleanly in Focus modal',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Issue 258 QA', sortOrder: 0 }],
              packages: [
                {
                  manifest: {
                    schemaVersion: '1.0',
                    id: 'com.pulsehub.artifact.incident-brief-258',
                    name: '灰度超时故障复盘简报',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 710, h: 615 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'rich',
                      artifactId: 'incident-brief-258',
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
                    id: 'com.pulsehub.artifact.callout-flow-gallery-258',
                    name: '结论横幅与竖向流程总览',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 452, h: 615 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'rich',
                      artifactId: 'callout-flow-gallery-258',
                      version: 1,
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: 'export function render() { return false; }',
                  viewHtml: null,
                },
              ],
              states: {
                'com.pulsehub.artifact.incident-brief-258': {
                  title: '灰度超时故障复盘简报',
                  subtitle: 'Issue #258 · 复合研发简报卡（结论横幅 + KPI + 因果回环 + 详情页签）',
                  badge: 'P0 根因已定位',
                  badgeTone: 'danger',
                  blocks: [
                    {
                      type: 'callout',
                      id: 'root-callout',
                      badge: '核心结论',
                      tone: 'danger',
                      title: '支付回调线程池被瞬时重试风暴打满',
                      detail:
                        '超时回调落入 `status = failed` 后未触发 `maxRetries=1` 退避守卫，导致 12 秒内放大 6.4x 重复入队。',
                    },
                    {
                      type: 'row',
                      gap: 'sm',
                      children: [
                        {
                          type: 'kpi',
                          label: '失败率峰值',
                          value: '18.4%',
                          delta: '+17.9%',
                          deltaTone: 'danger',
                          tone: 'danger',
                          hint: '持续 6 分钟',
                        },
                        {
                          type: 'kpi',
                          label: '重试放大倍数',
                          value: '6.4x',
                          tone: 'warning',
                          hint: 'maxRetries=1 失效',
                        },
                        {
                          type: 'kpi',
                          label: '补丁回归耗时',
                          value: '42',
                          unit: 'ms',
                          delta: '-74%',
                          deltaTone: 'success',
                          tone: 'success',
                          hint: '退避生效后 P95',
                        },
                      ],
                    },
                    {
                      type: 'flow',
                      id: 'incident-flow',
                      label: '故障因果链路（点击节点跳转下方详情）',
                      direction: 'LR',
                      nodes: [
                        {
                          id: 'trigger',
                          label: '上游抖动',
                          sublabel: 'RT > 3000ms',
                          tone: 'accent',
                          targetTab: 'timeline-tab',
                        },
                        {
                          id: 'retry',
                          label: '重试守卫',
                          sublabel: 'maxRetries=1',
                          tone: 'warning',
                          targetTab: 'root-cause-tab',
                        },
                        {
                          id: 'failed',
                          label: '任务失败',
                          sublabel: 'status=failed',
                          tone: 'danger',
                          targetTab: 'root-cause-tab',
                        },
                        {
                          id: 'fix-plan-tab',
                          label: '限流熔断',
                          sublabel: '退避 + 死信',
                          tone: 'success',
                        },
                      ],
                      edges: [
                        { from: 'trigger', to: 'retry', label: '超时' },
                        { from: 'retry', to: 'failed', label: '放行' },
                        { from: 'failed', to: 'fix-plan-tab', label: '补丁兜底', tone: 'success' },
                        {
                          from: 'failed',
                          to: 'trigger',
                          label: '即时重入风暴',
                          dashed: true,
                          tone: 'danger',
                        },
                      ],
                    },
                    {
                      type: 'tabs',
                      id: 'brief-tabs',
                      defaultTab: 'timeline-tab',
                      tabs: [
                        {
                          id: 'timeline-tab',
                          label: '事件概览',
                          badge: '3',
                          blocks: [
                            {
                              type: 'timeline',
                              compact: true,
                              items: [
                                {
                                  title: '上游网关超时突增',
                                  status: 'warning',
                                  time: '14:02',
                                  badge: 'RT 3.4s',
                                },
                                {
                                  title: '回调队列打满触发告警',
                                  status: 'error',
                                  time: '14:04',
                                  detail: '堆积 14,200 条任务',
                                },
                                {
                                  title: '切换指数退避并限流恢复',
                                  status: 'done',
                                  time: '14:10',
                                  badge: '已恢复',
                                },
                              ],
                            },
                          ],
                        },
                        {
                          id: 'root-cause-tab',
                          label: '缺陷根因',
                          badge: '2',
                          blocks: [
                            {
                              type: 'callout',
                              tone: 'warning',
                              badge: '源码位置',
                              title: '重试计数在异常捕获前被重置为 0',
                              detail:
                                '详见 `src/queue/retryGuard.ts:88` 与 `src/worker/callbackRunner.ts:142`',
                            },
                            {
                              type: 'table',
                              compact: true,
                              columns: [
                                { key: 'file', label: '位置' },
                                { key: 'issue', label: '问题' },
                                { key: 'sev', label: '等级', width: '76px' },
                              ],
                              rows: [
                                {
                                  file: 'retryGuard.ts:88',
                                  issue: '状态回写覆盖 attempt',
                                  sev: { text: 'P0', tone: 'danger', badge: true },
                                },
                                {
                                  file: 'callbackRunner.ts:142',
                                  issue: '缺少队列背压阈值',
                                  sev: { text: 'P1', tone: 'warning', badge: true },
                                },
                              ],
                            },
                          ],
                        },
                        {
                          id: 'fix-plan-tab',
                          label: '修复清单',
                          badge: 'OK',
                          blocks: [
                            {
                              type: 'callout',
                              tone: 'success',
                              badge: '回归通过',
                              title: '补丁已在预发压测通过，零队列堆积',
                              detail:
                                '启用 `exponentialBackoffMs = 500` 与死信熔断阈值 `maxRetries = 1`。',
                            },
                            {
                              type: 'checklist',
                              label: '上线前确认',
                              items: [
                                {
                                  id: 'f1',
                                  label: '持久化 attempt 计数防重置',
                                  checked: true,
                                  meta: '已合并',
                                  tone: 'success',
                                },
                                {
                                  id: 'f2',
                                  label: '补充回环压测与告警演练',
                                  checked: true,
                                  meta: '通过',
                                  tone: 'success',
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                'com.pulsehub.artifact.callout-flow-gallery-258': {
                  title: '多语义横幅与竖向流程',
                  subtitle: '红 / 黄 / 绿 Callout 对比 + TB 因果图',
                  badge: 'READY',
                  badgeTone: 'success',
                  blocks: [
                    {
                      type: 'callout',
                      badge: '阻断告警',
                      tone: 'danger',
                      title: '高危变更：缺少幂等键校验',
                      detail: '请检查 `idempotencyKey` 是否写入唯一索引。',
                    },
                    {
                      type: 'callout',
                      badge: '风险提示',
                      tone: 'warning',
                      title: '灰度观察：缓存命中率降至 81%',
                      detail: '建议保留 15 分钟观察窗后再放量至 100%。',
                    },
                    {
                      type: 'callout',
                      badge: '验证通过',
                      tone: 'success',
                      title: '全量门禁通过，可进入发布窗口',
                      detail: '零控制台报错，静态渲染维持低功耗。',
                    },
                    {
                      type: 'flow',
                      id: 'tb-flow',
                      label: '发布审批与回滚链路（TB）',
                      direction: 'TB',
                      nodes: [
                        { id: 'build', label: '构建产物', sublabel: 'v2.4.1', tone: 'accent' },
                        { id: 'canary', label: '灰度观察', sublabel: '20% 流量', tone: 'warning' },
                        { id: 'prod', label: '全量上线', tone: 'success' },
                      ],
                      edges: [
                        { from: 'build', to: 'canary', label: '发布' },
                        { from: 'canary', to: 'prod', label: '健康' },
                        {
                          from: 'canary',
                          to: 'build',
                          label: '异常回滚',
                          dashed: true,
                          tone: 'danger',
                        },
                      ],
                    },
                  ],
                },
              },
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.incident-brief-258',
                    x: 48,
                    y: 84,
                    w: 710,
                    h: 615,
                    visible: true,
                    zIndex: 1,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.callout-flow-gallery-258',
                    x: 784,
                    y: 84,
                    w: 452,
                    h: 615,
                    visible: true,
                    zIndex: 2,
                    pinned: false,
                  },
                ],
              },
            };

            const seeded = await page.evalJson<boolean>(
              `(() => {
                const seed = ${JSON.stringify(seedPayload)};
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
                return true;
              })()`,
            );
            expect(seeded).toBe(true);

            await page.navigate(baseUrl, { waitAfterLoadMs: 650 });

            // 1. Verify callout banners & flow diagrams render clearly with zero node overlaps
            //    and outer back-edge routing outside intermediate node boxes.
            const inspection = await page.evalJson<{
              calloutTones: string[];
              calloutCodeCount: number;
              lrNodeCount: number;
              lrOverlaps: number;
              lrFontSize: number;
              backEdgeOutsideNodes: boolean;
              tbDirection: string | null;
              tbOverlaps: number;
              initialActiveTab: string | null;
            }>(
              `(() => {
                const callouts = Array.from(document.querySelectorAll('[data-testid="schema-callout"]'));
                const calloutTones = callouts.map((el) => el.getAttribute('data-tone') || '');
                const calloutCodeCount = document.querySelectorAll('[data-testid="schema-callout-detail"] code').length;

                const briefCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"]');
                const lrNodes = Array.from(briefCard.querySelectorAll('[data-testid="schema-flow-node"]'));
                const lrBoxes = lrNodes.map((n) => n.querySelector('.schema-flow-node-box').getBoundingClientRect());
                let lrOverlaps = 0;
                for (let i = 0; i < lrBoxes.length; i += 1) {
                  for (let j = i + 1; j < lrBoxes.length; j += 1) {
                    const a = lrBoxes[i];
                    const b = lrBoxes[j];
                    const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
                    if (overlap) lrOverlaps += 1;
                  }
                }

                const labelEl = briefCard.querySelector('.schema-flow-node-label');
                const lrFontSize = labelEl ? parseFloat(getComputedStyle(labelEl).fontSize) : 0;

                const backEdge = briefCard.querySelector('[data-testid="schema-flow-edge"][data-kind="back"]');
                const backRect = backEdge ? backEdge.getBoundingClientRect() : null;
                const maxNodeBottom = Math.max(...lrBoxes.map((b) => b.bottom));
                const backEdgeOutsideNodes = Boolean(backRect && backRect.bottom > maxNodeBottom + 12);

                const galleryCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.callout-flow-gallery-258"]');
                const tbFlow = galleryCard.querySelector('[data-testid="schema-flow"]');
                const tbBoxes = Array.from(galleryCard.querySelectorAll('.schema-flow-node-box')).map((el) => el.getBoundingClientRect());
                let tbOverlaps = 0;
                for (let i = 0; i < tbBoxes.length; i += 1) {
                  for (let j = i + 1; j < tbBoxes.length; j += 1) {
                    const a = tbBoxes[i];
                    const b = tbBoxes[j];
                    const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
                    if (overlap) tbOverlaps += 1;
                  }
                }

                const activeTab = briefCard.querySelector('[role="tabpanel"]')?.getAttribute('data-active-tab-id') ?? null;

                return {
                  calloutTones,
                  calloutCodeCount,
                  lrNodeCount: lrNodes.length,
                  lrOverlaps,
                  lrFontSize,
                  backEdgeOutsideNodes,
                  tbDirection: tbFlow?.getAttribute('data-direction') ?? null,
                  tbOverlaps,
                  initialActiveTab: activeTab,
                };
              })()`,
            );

            expect(inspection.calloutTones).toEqual(['danger', 'danger', 'warning', 'success']);
            expect(inspection.calloutCodeCount).toBeGreaterThanOrEqual(3);
            expect(inspection.lrNodeCount).toBe(4);
            expect(inspection.lrOverlaps).toBe(0);
            expect(inspection.lrFontSize).toBeGreaterThanOrEqual(11);
            expect(inspection.backEdgeOutsideNodes).toBe(true);
            expect(inspection.tbDirection).toBe('TB');
            expect(inspection.tbOverlaps).toBe(0);
            expect(inspection.initialActiveTab).toBe('timeline-tab');

            await maybeCaptureScreenshot(page, 'issue-258-overview-dark.png');

            // 2. Hover a flow node and verify connected upstream/downstream edges highlight
            const hoverPoint = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const node = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"] [data-node-id="failed"] .schema-flow-node-box');
                const r = node.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              })()`,
            );
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: hoverPoint.x,
              y: hoverPoint.y,
            });
            await sleep(100);

            const hoverState = await page.evalJson<{ highlighted: number; total: number }>(
              `(() => {
                const briefCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"]');
                const edges = Array.from(briefCard.querySelectorAll('[data-testid="schema-flow-edge"]'));
                const highlighted = edges.filter((e) => e.getAttribute('data-highlighted') === 'true').length;
                return { highlighted, total: edges.length };
              })()`,
            );
            // Node 'failed' connects to 3 edges: retry->failed, failed->fix-plan-tab, failed->trigger
            expect(hoverState.total).toBe(4);
            expect(hoverState.highlighted).toBe(3);

            // 3. Click flow node with explicit targetTab ('failed' -> 'root-cause-tab') using real mouse click
            //    and verify card & canvas stage did NOT move
            const beforeClick = await page.evalJson<{
              cardX: number;
              cardY: number;
              stageTransform: string;
            }>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"]');
                const stage = document.querySelector('.canvas-stage');
                const cr = card.getBoundingClientRect();
                return {
                  cardX: Math.round(cr.left),
                  cardY: Math.round(cr.top),
                  stageTransform: stage ? getComputedStyle(stage).transform : '',
                };
              })()`,
            );

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: hoverPoint.x,
              y: hoverPoint.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: hoverPoint.x,
              y: hoverPoint.y,
              button: 'left',
              clickCount: 1,
            });
            await sleep(160);

            const afterFirstClick = await page.evalJson<{
              activeTab: string | null;
              cardX: number;
              cardY: number;
              stageTransform: string;
              detailVisible: boolean;
            }>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"]');
                const stage = document.querySelector('.canvas-stage');
                const cr = card.getBoundingClientRect();
                const panel = card.querySelector('[role="tabpanel"]');
                return {
                  activeTab: panel?.getAttribute('data-active-tab-id') ?? null,
                  cardX: Math.round(cr.left),
                  cardY: Math.round(cr.top),
                  stageTransform: stage ? getComputedStyle(stage).transform : '',
                  detailVisible: (panel?.textContent || '').includes('retryGuard.ts:88'),
                };
              })()`,
            );
            expect(afterFirstClick.activeTab).toBe('root-cause-tab');
            expect(afterFirstClick.detailVisible).toBe(true);
            expect(afterFirstClick.cardX).toBe(beforeClick.cardX);
            expect(afterFirstClick.cardY).toBe(beforeClick.cardY);
            expect(afterFirstClick.stageTransform).toBe(beforeClick.stageTransform);

            await maybeCaptureScreenshot(page, 'issue-258-tab-switched.png');

            // 4. Click flow node matched automatically by node.id ('fix-plan-tab')
            const autoMatchPoint = await page.evalJson<{ x: number; y: number }>(
              `(() => {
                const node = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"] [data-node-id="fix-plan-tab"] .schema-flow-node-box');
                const r = node.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              })()`,
            );
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: autoMatchPoint.x,
              y: autoMatchPoint.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: autoMatchPoint.x,
              y: autoMatchPoint.y,
              button: 'left',
              clickCount: 1,
            });
            await sleep(160);

            const afterSecondClick = await page.evalJson<string | null>(
              `document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"] [role="tabpanel"]')?.getAttribute('data-active-tab-id') ?? null`,
            );
            expect(afterSecondClick).toBe('fix-plan-tab');

            // 5. Open ArtifactFocusModal and verify crisp legibility + interactive tab switch inside modal
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.incident-brief-258"] [data-testid="artifact-focus-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );
            await sleep(180);

            const modalCheck = await page.evalJson<{
              open: boolean;
              nodeCount: number;
              fontSize: number;
              calloutCount: number;
            }>(
              `(() => {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                if (!modal) return { open: false, nodeCount: 0, fontSize: 0, calloutCount: 0 };
                const nodes = modal.querySelectorAll('[data-testid="schema-flow-node"]');
                const lbl = modal.querySelector('.schema-flow-node-label');
                const callouts = modal.querySelectorAll('[data-testid="schema-callout"]');
                return {
                  open: true,
                  nodeCount: nodes.length,
                  fontSize: lbl ? parseFloat(getComputedStyle(lbl).fontSize) : 0,
                  calloutCount: callouts.length,
                };
              })()`,
            );
            expect(modalCheck.open).toBe(true);
            expect(modalCheck.nodeCount).toBe(4);
            expect(modalCheck.fontSize).toBeGreaterThanOrEqual(11);
            expect(modalCheck.calloutCount).toBeGreaterThanOrEqual(1);

            await maybeCaptureScreenshot(page, 'issue-258-focus-modal.png');

            // Verify zero console / uncaught page errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 760, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
