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

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_247_SCREENSHOTS === '1';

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

describe('L3: ACP Timeline Artifact Focus Pills (same-canvas, cross-canvas, archived, removed)', () => {
  browserIt(
    'centers same-canvas & cross-canvas delivered cards with locate highlight, and gracefully handles archived/removed cards with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 400 });

            const canvases = [
              { id: 'default', name: '默认画布', sortOrder: 0 },
              { id: 'ops', name: '发布看板', sortOrder: 1 },
            ];

            const customWidgets = [
              {
                manifest: {
                  schemaVersion: '1.0',
                  id: 'com.pulsehub.artifact.perf-brief',
                  name: 'Q4 性能基准分析',
                  version: '0.1.0',
                  author: 'acp:canvas_deliver',
                  renderer: 'schema',
                  defaultSize: { w: 420, h: 300 },
                  topics: [],
                  sources: [],
                  permissions: { network: [], commands: [] },
                  configSchema: {},
                  actions: [],
                  allowAiRead: true,
                  artifact: {
                    kind: 'rich',
                    sourceSessionId: 'acp-247-demo',
                    artifactId: 'perf-brief',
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
                  id: 'com.pulsehub.artifact.ops-release',
                  name: '灰度发布核验清单',
                  version: '0.1.0',
                  author: 'acp:canvas_deliver',
                  renderer: 'schema',
                  defaultSize: { w: 420, h: 280 },
                  topics: [],
                  sources: [],
                  permissions: { network: [], commands: [] },
                  configSchema: {},
                  actions: [],
                  allowAiRead: true,
                  artifact: {
                    kind: 'rich',
                    sourceSessionId: 'acp-247-demo',
                    artifactId: 'ops-release',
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
                  id: 'com.pulsehub.artifact.old-rfc',
                  name: '旧版架构方案',
                  version: '0.1.0',
                  author: 'acp:canvas_deliver',
                  renderer: 'schema',
                  defaultSize: { w: 400, h: 240 },
                  topics: [],
                  sources: [],
                  permissions: { network: [], commands: [] },
                  configSchema: {},
                  actions: [],
                  allowAiRead: true,
                  artifact: {
                    kind: 'markdown',
                    sourceSessionId: 'acp-247-demo',
                    artifactId: 'old-rfc',
                    version: 1,
                    archivedAt: 1700000000000,
                    archivedFromCanvasId: 'default',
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
                  widgetId: 'com.pulsehub.artifact.perf-brief',
                  x: 1620,
                  y: 780,
                  w: 420,
                  h: 300,
                  visible: true,
                  zIndex: 3,
                  pinned: false,
                },
              ],
              ops: [
                {
                  canvasId: 'ops',
                  widgetId: 'com.pulsehub.artifact.ops-release',
                  x: 840,
                  y: 420,
                  w: 420,
                  h: 280,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                },
              ],
            };

            const states = {
              'com.pulsehub.artifact.perf-brief': {
                title: 'Q4 性能基准分析',
                subtitle: 'Worker 沙箱帧耗时与 Push 延迟对比',
                badge: '已验证',
                badgeTone: 'success',
                blocks: [
                  {
                    type: 'row',
                    gap: 'sm',
                    children: [
                      { type: 'kpi', label: 'Push P95', value: '18', unit: 'ms', delta: '-47%', tone: 'success' },
                      { type: 'kpi', label: '静止帧率', value: '0', unit: 'FPS', tone: 'accent' },
                    ],
                  },
                  {
                    type: 'bar_chart',
                    label: '阶段耗时对比',
                    unit: 'ms',
                    showDelta: true,
                    items: [
                      { label: '事件入队', value: 6, compareValue: 11, tone: 'success' },
                      { label: '沙箱清洗', value: 9, compareValue: 18, tone: 'success' },
                      { label: '首帧渲染', value: 3, compareValue: 5, tone: 'accent' },
                    ],
                  },
                ],
              },
              'com.pulsehub.artifact.ops-release': {
                title: '灰度发布核验清单',
                subtitle: 'v0.1.8 预发布门禁',
                badge: '进行中',
                badgeTone: 'accent',
                blocks: [
                  {
                    type: 'checklist',
                    label: '上线检查项',
                    items: [
                      { id: 'c1', label: 'Rust 与前端全量门禁通过', checked: true },
                      { id: 'c2', label: '静止态 0 FPS 抽检通过', checked: true },
                      { id: 'c3', label: '确认正式发布窗口', checked: false },
                    ],
                  },
                ],
              },
            };

            const sessions = [
              {
                sessionId: 'acp-247-demo',
                canvasId: 'default',
                title: '性能与发布助手',
                engine: 'claude',
                cwd: '/tmp/workspace/pulse-hub',
                x: 60,
                y: 80,
                w: 400,
                h: 460,
                visible: true,
                zIndex: 2,
                pinned: false,
                status: 'done',
                autoDeliverArtifacts: true,
                createdAt: 1000,
                updatedAt: 2000,
                timeline: [
                  {
                    id: 'u-1',
                    kind: 'user',
                    text: '帮我汇总 Q4 性能基准对比与灰度发布清单',
                    ts: 1001,
                  },
                  {
                    id: 'tc-1',
                    kind: 'tool',
                    toolCallId: 'call-deliver-perf',
                    title: 'canvas_deliver',
                    status: 'completed',
                    rawInput: {
                      artifactId: 'perf-brief',
                      kind: 'rich',
                      title: 'Q4 性能基准分析',
                    },
                    rawOutput: {
                      ok: true,
                      widgetId: 'com.pulsehub.artifact.perf-brief',
                      artifactId: 'perf-brief',
                      title: 'Q4 性能基准分析',
                      canvasId: 'default',
                      version: 1,
                      replyHint:
                        '产物卡「Q4 性能基准分析」已在画布完整呈现；最终对话回复保持极简导读。',
                    },
                    ts: 1002,
                  },
                  {
                    id: 'tc-2',
                    kind: 'tool',
                    toolCallId: 'call-deliver-ops',
                    title: 'canvas_deliver',
                    status: 'completed',
                    rawOutput: {
                      ok: true,
                      widgetId: 'com.pulsehub.artifact.ops-release',
                      artifactId: 'ops-release',
                      title: '灰度发布核验清单',
                      canvasId: 'ops',
                      version: 1,
                    },
                    ts: 1003,
                  },
                  {
                    id: 'tc-3',
                    kind: 'tool',
                    toolCallId: 'call-deliver-archived',
                    title: 'canvas_deliver',
                    status: 'completed',
                    rawOutput: {
                      ok: true,
                      widgetId: 'com.pulsehub.artifact.old-rfc',
                      artifactId: 'old-rfc',
                      title: '旧版架构方案',
                      canvasId: 'default',
                      version: 1,
                    },
                    ts: 1004,
                  },
                  {
                    id: 'tc-4',
                    kind: 'tool',
                    toolCallId: 'call-deliver-removed',
                    title: 'canvas_deliver',
                    status: 'completed',
                    rawOutput: {
                      ok: true,
                      widgetId: 'com.pulsehub.artifact.removed-notes',
                      artifactId: 'removed-notes',
                      title: '临时排查草稿',
                      canvasId: 'default',
                      version: 1,
                    },
                    ts: 1005,
                  },
                  {
                    id: 'a-1',
                    kind: 'assistant',
                    text: '已完成分析并交付 **「Q4 性能基准分析」** 与 **「灰度发布核验清单」**：Push P95 延迟从 34ms 降至 18ms（-47%），静止态保持 0 FPS。请确认是否按清单推进今晚灰度窗口。',
                    ts: 1006,
                  },
                ],
              },
            ];

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                activeCanvasId: 'default',
                locale: 'zh-CN',
                themeId: 'midnight',
                autoDeliverCanvasArtifacts: true
              }));
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(states))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(sessions))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 800 });

            // 1. Wait for timeline artifact pills and verify all 4 statuses render cleanly
            const pillSummary = await page.evalJson<
              Array<{
                widgetId: string | null;
                status: string | null;
                ariaDisabled: string | null;
                text: string;
              }>
            >(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for timeline artifact focus pills');
              };
              const pills = await waitFor(() => {
                const list = Array.from(document.querySelectorAll('[data-testid="acp-timeline-artifact-link"]'));
                return list.length === 4 ? list : null;
              });
              return pills.map((el) => ({
                widgetId: el.getAttribute('data-widget-id'),
                status: el.getAttribute('data-artifact-status'),
                ariaDisabled: el.getAttribute('aria-disabled'),
                text: (el.textContent || '').trim(),
              }));
            })()`);

            expect(pillSummary).toHaveLength(4);
            expect(pillSummary[0]).toMatchObject({
              widgetId: 'com.pulsehub.artifact.perf-brief',
              status: 'same-canvas',
              ariaDisabled: null,
            });
            expect(pillSummary[0].text).toContain('Q4 性能基准分析');
            expect(pillSummary[0].text).toContain('定位卡片');
            expect(pillSummary[0].text).not.toContain('com.pulsehub.');

            expect(pillSummary[1]).toMatchObject({
              widgetId: 'com.pulsehub.artifact.ops-release',
              status: 'cross-canvas',
              ariaDisabled: null,
            });
            expect(pillSummary[1].text).toContain('发布看板');
            expect(pillSummary[1].text).toContain('定位卡片');

            expect(pillSummary[2]).toMatchObject({
              widgetId: 'com.pulsehub.artifact.old-rfc',
              status: 'archived',
              ariaDisabled: 'true',
            });
            expect(pillSummary[2].text).toContain('已归档');

            expect(pillSummary[3]).toMatchObject({
              widgetId: 'com.pulsehub.artifact.removed-notes',
              status: 'removed',
              ariaDisabled: 'true',
            });
            expect(pillSummary[3].text).toContain('已移除');

            await maybeCaptureScreenshot(page.cdp, 'issue-247-timeline-pills.png');

            // 2. Clicking archived / removed pill must NOT move viewport and must present a gentle toast
            const beforeUnavailable = await page.evalJson<{
              transform: string;
              toastAfterArchived: string;
              transformAfterArchived: string;
              toastAfterRemoved: string;
              transformAfterRemoved: string;
            }>(`(async () => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const before = stage ? stage.style.transform : '';
              const archivedBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-artifact-status="archived"]');
              archivedBtn.click();
              await new Promise((r) => setTimeout(r, 120));
              const toastAfterArchived = (document.querySelector('.hud-toast, .hud-toast-structured')?.textContent || '').trim();
              const transformAfterArchived = stage ? stage.style.transform : '';

              const removedBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-artifact-status="removed"]');
              removedBtn.click();
              await new Promise((r) => setTimeout(r, 120));
              const toastAfterRemoved = (document.querySelector('.hud-toast, .hud-toast-structured')?.textContent || '').trim();
              const transformAfterRemoved = stage ? stage.style.transform : '';

              return {
                transform: before,
                toastAfterArchived,
                transformAfterArchived,
                toastAfterRemoved,
                transformAfterRemoved,
              };
            })()`);

            expect(beforeUnavailable.transformAfterArchived).toBe(beforeUnavailable.transform);
            expect(beforeUnavailable.toastAfterArchived).toContain('旧版架构方案');
            expect(beforeUnavailable.toastAfterArchived).toContain('已归档');
            expect(beforeUnavailable.transformAfterRemoved).toBe(beforeUnavailable.transform);
            expect(beforeUnavailable.toastAfterRemoved).toContain('临时排查草稿');
            expect(beforeUnavailable.toastAfterRemoved).toContain('已从画布移除');

            // 3. Click the same-canvas offscreen artifact pill -> centers smoothly and highlights card
            const sameCanvasFocus = await page.evalJson<{
              beforeOffscreen: boolean;
              afterCenteredXDiff: number;
              afterCenteredYDiff: number;
              highlighted: boolean;
            }>(`(async () => {
              const card = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.perf-brief"]');
              const beforeRect = card.getBoundingClientRect();
              const beforeOffscreen = beforeRect.left > window.innerWidth || beforeRect.top > window.innerHeight;

              const focusBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-widget-id="com.pulsehub.artifact.perf-brief"]');
              focusBtn.click();
              await new Promise((r) => setTimeout(r, 420));

              const afterRect = card.getBoundingClientRect();
              const cx = afterRect.left + afterRect.width / 2;
              const cy = afterRect.top + afterRect.height / 2;
              return {
                beforeOffscreen,
                afterCenteredXDiff: Math.abs(cx - window.innerWidth / 2),
                afterCenteredYDiff: Math.abs(cy - window.innerHeight / 2),
                highlighted: card.classList.contains('widget-frame-locate-highlight'),
              };
            })()`);

            expect(sameCanvasFocus.beforeOffscreen).toBe(true);
            expect(sameCanvasFocus.afterCenteredXDiff).toBeLessThan(120);
            expect(sameCanvasFocus.afterCenteredYDiff).toBeLessThan(120);
            expect(sameCanvasFocus.highlighted).toBe(true);

            await maybeCaptureScreenshot(page.cdp, 'issue-247-same-canvas-focus.png');

            // 4. Expand the process_group & verify inline step focus button also triggers cross-canvas jump
            const crossCanvasFocus = await page.evalJson<{
              processCollapsedBefore: boolean;
              processBodyVisibleAfter: boolean;
              switchedCardVisible: boolean;
              highlighted: boolean;
              centeredXDiff: number;
              centeredYDiff: number;
            }>(`(async () => {
              const trigger = document.querySelector('[data-session-id="acp-247-demo"] [data-testid="acp-process-trigger"]');
              if (!trigger) throw new Error('Missing process_group trigger');
              const processCollapsedBefore = trigger.getAttribute('aria-expanded') === 'false';
              trigger.click();
              await new Promise((r) => setTimeout(r, 80));
              const processBodyVisibleAfter = Boolean(
                document.querySelector('[data-session-id="acp-247-demo"] [data-testid="acp-process-body"]'),
              );

              const stepBtn = document.querySelector('[data-testid="acp-tool-step-artifact-locate"][data-widget-id="com.pulsehub.artifact.ops-release"]');
              if (!stepBtn) throw new Error('Missing inline step focus button');
              stepBtn.click();

              const end = Date.now() + 6000;
              let opsCard = null;
              while (Date.now() < end) {
                opsCard = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.ops-release"]');
                if (opsCard) break;
                await new Promise((r) => setTimeout(r, 40));
              }
              if (!opsCard) throw new Error('Cross-canvas target artifact card did not render');
              await new Promise((r) => setTimeout(r, 420));

              const rect = opsCard.getBoundingClientRect();
              const cx = rect.left + rect.width / 2;
              const cy = rect.top + rect.height / 2;
              return {
                processCollapsedBefore,
                processBodyVisibleAfter,
                switchedCardVisible: rect.width > 100 && rect.height > 100,
                highlighted: opsCard.classList.contains('widget-frame-locate-highlight'),
                centeredXDiff: Math.abs(cx - window.innerWidth / 2),
                centeredYDiff: Math.abs(cy - window.innerHeight / 2),
              };
            })()`);

            expect(crossCanvasFocus.processCollapsedBefore).toBe(true);
            expect(crossCanvasFocus.processBodyVisibleAfter).toBe(true);
            expect(crossCanvasFocus.switchedCardVisible).toBe(true);
            expect(crossCanvasFocus.highlighted).toBe(true);
            expect(crossCanvasFocus.centeredXDiff).toBeLessThan(120);
            expect(crossCanvasFocus.centeredYDiff).toBeLessThan(120);

            await maybeCaptureScreenshot(page.cdp, 'issue-247-cross-canvas-focus.png');

            // 5. Verify deterministic en-US locale rendering ('Focus card' / 'Archived' / 'Removed')
            await page.evalJson(`(() => {
              const cur = JSON.parse(localStorage.getItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}) || '{}');
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                ...cur,
                activeCanvasId: 'default',
                locale: 'en-US'
              }));
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 700 });

            const enSummary = await page.evalJson<{
              sameText: string;
              archivedText: string;
              removedText: string;
              archivedToast: string;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for en-US timeline artifact focus pills');
              };
              await waitFor(() => document.querySelectorAll('[data-testid="acp-timeline-artifact-link"]').length === 4);
              const sameBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-artifact-status="same-canvas"]');
              const archivedBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-artifact-status="archived"]');
              const removedBtn = document.querySelector('[data-testid="acp-timeline-artifact-link"][data-artifact-status="removed"]');
              archivedBtn.click();
              await new Promise((r) => setTimeout(r, 120));
              const archivedToast = (document.querySelector('.hud-toast, .hud-toast-structured')?.textContent || '').trim();
              return {
                sameText: (sameBtn?.textContent || '').trim(),
                archivedText: (archivedBtn?.textContent || '').trim(),
                removedText: (removedBtn?.textContent || '').trim(),
                archivedToast,
              };
            })()`);

            expect(enSummary.sameText).toContain('Focus card');
            expect(enSummary.archivedText).toContain('Archived');
            expect(enSummary.removedText).toContain('Removed');
            expect(enSummary.archivedToast).toContain('is archived');

            await sleep(50);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    30_000,
  );
});
