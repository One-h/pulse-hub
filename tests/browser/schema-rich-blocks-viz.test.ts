import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const CAPTURE_DIR = process.env.PULSE_HUB_CAPTURE_ISSUE_231_DIR?.trim() || '';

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

describe('L3: SchemaCard Visual Rich Blocks (bar_chart, media_compare, timeline) Browser E2E', () => {
  browserIt(
    'renders bar_chart, media_compare (slider drag without canvas drag + gallery lightbox Esc), and 5-status timeline in rich canvas_deliver cards with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            // Generate crisp raster PNG data URLs on an offscreen HTML canvas in the browser
            // so both automated assertions and visual QA screenshots show clear Before/After UI frames.
            const seeded = await page.evalJson<boolean>(
              `(() => {
                function makeShot(opts) {
                  const c = document.createElement('canvas');
                  c.width = 480;
                  c.height = 300;
                  const ctx = c.getContext('2d');
                  if (!ctx) return '';
                  const grad = ctx.createLinearGradient(0, 0, 480, 300);
                  grad.addColorStop(0, opts.bg0);
                  grad.addColorStop(1, opts.bg1);
                  ctx.fillStyle = grad;
                  ctx.fillRect(0, 0, 480, 300);

                  // Mock card chrome
                  ctx.fillStyle = opts.panel;
                  ctx.fillRect(28, 28, 424, 244);
                  ctx.strokeStyle = opts.accent;
                  ctx.lineWidth = 3;
                  ctx.strokeRect(28, 28, 424, 244);

                  // Header pill
                  ctx.fillStyle = opts.accent;
                  ctx.fillRect(48, 48, 128, 24);
                  ctx.fillStyle = '#0b0c0f';
                  ctx.font = 'bold 14px system-ui, sans-serif';
                  ctx.fillText(opts.badge, 58, 65);

                  // Mock metric bars inside shot
                  ctx.fillStyle = opts.text;
                  ctx.font = 'bold 26px system-ui, sans-serif';
                  ctx.fillText(opts.headline, 48, 122);

                  ctx.font = '15px system-ui, sans-serif';
                  ctx.fillStyle = opts.subtext;
                  ctx.fillText(opts.subtitle, 48, 152);

                  const bars = opts.bars || [0.7, 0.5, 0.85];
                  bars.forEach((ratio, i) => {
                    const y = 178 + i * 28;
                    ctx.fillStyle = 'rgba(255,255,255,0.12)';
                    ctx.fillRect(48, y, 360, 14);
                    ctx.fillStyle = opts.accent;
                    ctx.fillRect(48, y, Math.round(360 * ratio), 14);
                  });
                  return c.toDataURL('image/png');
                }

                const beforePng = makeShot({
                  bg0: '#1f1622',
                  bg1: '#2f1928',
                  panel: '#18131d',
                  accent: '#fb7185',
                  text: '#fde2e7',
                  subtext: '#d8a6b2',
                  badge: 'BEFORE v1.0',
                  headline: 'Cold Start 1,240 ms',
                  subtitle: 'Legacy flat table · high frame jitter',
                  bars: [0.92, 0.78, 0.84],
                });
                const afterPng = makeShot({
                  bg0: '#0f1c24',
                  bg1: '#10292b',
                  panel: '#111a22',
                  accent: '#34d399',
                  text: '#ecfdf5',
                  subtext: '#86efac',
                  badge: 'AFTER v2.0',
                  headline: 'Cold Start 470 ms (-62%)',
                  subtitle: 'Rich viz blocks · 0 FPS static idle',
                  bars: [0.35, 0.28, 0.31],
                });
                const galleryDarkPng = makeShot({
                  bg0: '#101524',
                  bg1: '#18203a',
                  panel: '#131722',
                  accent: '#7c8cf8',
                  text: '#eef2ff',
                  subtext: '#a5b4fc',
                  badge: 'DARK THEME',
                  headline: 'Release Dashboard',
                  subtitle: 'Native --ph-* tokens in Obsidian mode',
                  bars: [0.68, 0.52, 0.88],
                });
                const galleryLightPng = makeShot({
                  bg0: '#e8eef7',
                  bg1: '#dbe5f4',
                  panel: '#ffffff',
                  accent: '#4f46e5',
                  text: '#0f172a',
                  subtext: '#475569',
                  badge: 'LIGHT THEME',
                  headline: 'Release Dashboard',
                  subtitle: 'Crisp high-contrast light surface',
                  bars: [0.62, 0.74, 0.48],
                });
                const galleryTimelinePng = makeShot({
                  bg0: '#161b26',
                  bg1: '#1f2937',
                  panel: '#111827',
                  accent: '#fbbf24',
                  text: '#fef3c7',
                  subtext: '#cbd5e1',
                  badge: 'TIMELINE',
                  headline: '5-Stage Rollout',
                  subtitle: 'Done · Active · Warning · Error · Pending',
                  bars: [0.95, 0.64, 0.42],
                });

                const packages = [
                  {
                    manifest: {
                      schemaVersion: '1.0',
                      id: 'com.pulsehub.artifact.viz-perf-report',
                      name: '性能对比与发版报告',
                      version: '0.1.0',
                      author: 'acp:canvas_deliver',
                      renderer: 'schema',
                      defaultSize: { w: 460, h: 520 },
                      topics: [],
                      sources: [],
                      permissions: { network: [], commands: [] },
                      configSchema: {},
                      actions: [],
                      allowAiRead: true,
                      artifact: {
                        kind: 'rich',
                        artifactId: 'viz-perf-report',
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
                      id: 'com.pulsehub.artifact.viz-ui-compare',
                      name: '视觉验收对比画廊',
                      version: '0.1.0',
                      author: 'acp:canvas_deliver',
                      renderer: 'schema',
                      defaultSize: { w: 460, h: 520 },
                      topics: [],
                      sources: [],
                      permissions: { network: [], commands: [] },
                      configSchema: {},
                      actions: [],
                      allowAiRead: true,
                      artifact: {
                        kind: 'rich',
                        artifactId: 'viz-ui-compare',
                        version: 1,
                      },
                    },
                    logicJs: 'export function toContext(state) { return state; }',
                    viewJs: 'export function render() { return false; }',
                    viewHtml: null,
                  },
                ];

                const states = {
                  'com.pulsehub.artifact.viz-perf-report': {
                    title: '性能对比与发版报告',
                    subtitle: 'Issue #231 · SchemaCard 可视化积木验收',
                    badge: 'READY',
                    badgeTone: 'success',
                    blocks: [
                      {
                        type: 'bar_chart',
                        id: 'perf-compare',
                        label: '优化前后耗时对比',
                        unit: 'ms',
                        items: [
                          { label: '冷启动首屏', value: 470, compareValue: 1240, compareLabel: '优化前', tone: 'success', hint: '延迟按需加载' },
                          { label: '画布重绘 P95', value: 320, compareValue: 840, tone: 'success' },
                          { label: '索引构建', value: 640, compareValue: 500, tone: 'warning' },
                        ],
                      },
                      {
                        type: 'row',
                        gap: 'sm',
                        children: [
                          {
                            type: 'bar_chart',
                            id: 'ci-shards',
                            label: 'CI 分片耗时',
                            unit: 's',
                            orientation: 'vertical',
                            items: [
                              { label: 'Shard 1', value: 42, tone: 'accent' },
                              { label: 'Shard 2', value: 58, tone: 'success' },
                              { label: 'Shard 3', value: 36, tone: 'accent' },
                              { label: 'Shard 4', value: 71, tone: 'warning' },
                            ],
                          },
                          {
                            type: 'timeline',
                            id: 'release-stages',
                            label: '发版阶段时间线',
                            compact: true,
                            items: [
                              { id: 't1', title: '依赖审计', status: 'done', time: '14:02', badge: '通过' },
                              { id: 't2', title: '灰度放量', status: 'active', time: '14:08', detail: '20% 流量观察中' },
                              { id: 't3', title: '缓存预热', status: 'warning', badge: '轻微抖动' },
                              { id: 't4', title: '回滚演练', status: 'error', detail: '重试中' },
                              { id: 't5', title: '全量发布', status: 'pending', time: '待执行' },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  'com.pulsehub.artifact.viz-ui-compare': {
                    title: '视觉验收对比画廊',
                    subtitle: '滑块对比 + 多图灯箱 + 非法 URL 拦截',
                    badge: 'VISUAL QA',
                    badgeTone: 'accent',
                    blocks: [
                      {
                        type: 'tabs',
                        id: 'media-tabs',
                        defaultTab: 'compare',
                        tabs: [
                          {
                            id: 'compare',
                            label: '前后对比滑块',
                            blocks: [
                              {
                                type: 'media_compare',
                                id: 'ui-slider',
                                label: '卡片视觉改版对比',
                                before: { src: beforePng },
                                after: { src: afterPng },
                                initialPosition: 50,
                              },
                            ],
                          },
                          {
                            id: 'gallery',
                            label: '验收画廊',
                            badge: '3',
                            blocks: [
                              {
                                type: 'media_compare',
                                id: 'ui-gallery',
                                label: '多主题截图与安全拦截',
                                columns: 2,
                                items: [
                                  { src: galleryDarkPng, caption: '深色主题总览', tag: 'Dark' },
                                  { src: galleryLightPng, caption: '浅色主题总览', tag: 'Light' },
                                  { src: galleryTimelinePng, caption: '时间线状态', tag: 'Timeline' },
                                  { src: 'javascript:alert(1)', caption: '恶意脚本拦截测试', tag: 'Blocked' },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                };

                const layouts = {
                  default: [
                    {
                      canvasId: 'default',
                      widgetId: 'com.pulsehub.artifact.viz-perf-report',
                      x: 60,
                      y: 88,
                      w: 520,
                      h: 520,
                      visible: true,
                      zIndex: 1,
                      pinned: false,
                    },
                    {
                      canvasId: 'default',
                      widgetId: 'com.pulsehub.artifact.viz-ui-compare',
                      x: 616,
                      y: 88,
                      w: 520,
                      h: 520,
                      visible: true,
                      zIndex: 2,
                      pinned: false,
                    },
                  ],
                };

                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify([{ id: 'default', name: 'Visual QA', sortOrder: 0 }]));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(states));
                return true;
              })()`,
            );
            expect(seeded).toBe(true);

            await page.navigate(baseUrl, { waitAfterLoadMs: 650 });

            // 1. Verify bar_chart (horizontal + vertical) & 5-status timeline mount cleanly without overflow
            const overview = await page.evalJson<{
              barCharts: number;
              deltas: string[];
              timelineStatuses: string[];
              timelineConnectors: number;
              sliderPos: string | null;
              beforeLabel: string | null;
              afterLabel: string | null;
              overflowCount: number;
            }>(
              `(() => {
                const charts = Array.from(document.querySelectorAll('[data-testid="schema-bar-chart"]'));
                const deltas = Array.from(document.querySelectorAll('[data-testid="schema-bar-delta"]')).map((el) => (el.textContent || '').trim());
                const tlItems = Array.from(document.querySelectorAll('[data-testid="schema-timeline-item"]'));
                const tlStatuses = tlItems.map((el) => el.getAttribute('data-status') || '');
                const tlConnectors = document.querySelectorAll('.schema-timeline-connector').length;
                const slider = document.querySelector('[data-testid="schema-media-slider-handle"]');
                const beforeLabel = document.querySelector('[data-testid="schema-media-before-label"]')?.textContent?.trim() ?? null;
                const afterLabel = document.querySelector('[data-testid="schema-media-after-label"]')?.textContent?.trim() ?? null;
                let overflowCount = 0;
                for (const chart of charts) {
                  if (chart.scrollWidth > chart.clientWidth + 2) overflowCount += 1;
                }
                return {
                  barCharts: charts.length,
                  deltas,
                  timelineStatuses: tlStatuses,
                  timelineConnectors: tlConnectors,
                  sliderPos: slider?.getAttribute('aria-valuenow') ?? null,
                  beforeLabel,
                  afterLabel,
                  overflowCount,
                };
              })()`,
            );

            expect(overview.barCharts).toBe(2);
            expect(overview.deltas).toContain('-62%');
            expect(overview.deltas).toContain('+28%');
            expect(overview.timelineStatuses).toEqual([
              'done',
              'active',
              'warning',
              'error',
              'pending',
            ]);
            expect(overview.timelineConnectors).toBe(4);
            expect(overview.sliderPos).toBe('50');
            expect(overview.beforeLabel).toBeTruthy();
            expect(overview.afterLabel).toBeTruthy();
            expect(overview.overflowCount).toBe(0);

            await maybeCaptureScreenshot(page, 'issue-231-overview.png');

            // 2. Drag the media_compare slider with real CDP mouse events and verify canvas & card do NOT move
            const beforeDrag = await page.evalJson<{
              sliderLeft: number;
              sliderTop: number;
              sliderWidth: number;
              sliderHeight: number;
              cardX: number;
              cardY: number;
              stageTransform: string;
            }>(
              `(() => {
                const slider = document.querySelector('[data-testid="schema-media-slider"]');
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.viz-ui-compare"]');
                const stage = document.querySelector('.canvas-stage');
                const sr = slider.getBoundingClientRect();
                const cr = card.getBoundingClientRect();
                return {
                  sliderLeft: sr.left,
                  sliderTop: sr.top,
                  sliderWidth: sr.width,
                  sliderHeight: sr.height,
                  cardX: Math.round(cr.left),
                  cardY: Math.round(cr.top),
                  stageTransform: stage ? getComputedStyle(stage).transform : '',
                };
              })()`,
            );

            const startX = beforeDrag.sliderLeft + beforeDrag.sliderWidth * 0.5;
            const endX = beforeDrag.sliderLeft + beforeDrag.sliderWidth * 0.22;
            const midY = beforeDrag.sliderTop + beforeDrag.sliderHeight * 0.5;

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: startX,
              y: midY,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: (startX + endX) / 2,
              y: midY,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: endX,
              y: midY,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: endX,
              y: midY,
              button: 'left',
              clickCount: 1,
            });
            await sleep(120);

            const afterDrag = await page.evalJson<{
              sliderPos: number;
              cardX: number;
              cardY: number;
              stageTransform: string;
            }>(
              `(() => {
                const handle = document.querySelector('[data-testid="schema-media-slider-handle"]');
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.viz-ui-compare"]');
                const stage = document.querySelector('.canvas-stage');
                const cr = card.getBoundingClientRect();
                return {
                  sliderPos: Number(handle?.getAttribute('aria-valuenow') ?? -1),
                  cardX: Math.round(cr.left),
                  cardY: Math.round(cr.top),
                  stageTransform: stage ? getComputedStyle(stage).transform : '',
                };
              })()`,
            );

            expect(afterDrag.sliderPos).toBeGreaterThanOrEqual(15);
            expect(afterDrag.sliderPos).toBeLessThanOrEqual(30);
            // Crucial: dragging slider must NOT move card or pan the canvas
            expect(afterDrag.cardX).toBe(beforeDrag.cardX);
            expect(afterDrag.cardY).toBe(beforeDrag.cardY);
            expect(afterDrag.stageTransform).toBe(beforeDrag.stageTransform);

            await maybeCaptureScreenshot(page, 'issue-231-slider-dragged.png');

            // 3. Verify keyboard fine adjustment on slider handle
            const afterKeyPos = await page.evalJson<number>(
              `(() => {
                const handle = document.querySelector('[data-testid="schema-media-slider-handle"]');
                handle.focus();
                handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
                return Number(handle.getAttribute('aria-valuenow') ?? -1);
              })()`,
            );
            // Allow React commit
            await sleep(60);
            const committedKeyPos = await page.evalJson<number>(
              `Number(document.querySelector('[data-testid="schema-media-slider-handle"]')?.getAttribute('aria-valuenow') ?? -1)`,
            );
            expect(Math.max(afterKeyPos, committedKeyPos)).toBeGreaterThan(afterDrag.sliderPos);

            // 4. Switch to gallery tab, verify blocked javascript: item & open lightbox with nav + Esc close
            await page.evalJson<boolean>(
              `(() => {
                const tabs = Array.from(document.querySelectorAll('[data-widget-id="com.pulsehub.artifact.viz-ui-compare"] [role="tab"]'));
                if (tabs[1]) {
                  tabs[1].click();
                  return true;
                }
                return false;
              })()`,
            );
            await sleep(120);

            const galleryInfo = await page.evalJson<{
              validCount: number;
              blockedCount: number;
              hasJsImg: boolean;
            }>(
              `(() => {
                const gallery = document.querySelector('[data-testid="schema-media-gallery"]');
                const validCount = gallery ? gallery.querySelectorAll('[data-testid="schema-media-gallery-item"]').length : 0;
                const blockedCount = gallery ? gallery.querySelectorAll('[data-testid="schema-media-gallery-blocked"]').length : 0;
                const imgs = Array.from(document.querySelectorAll('img'));
                const hasJsImg = imgs.some((img) => (img.getAttribute('src') || '').toLowerCase().includes('javascript:'));
                return { validCount, blockedCount, hasJsImg };
              })()`,
            );
            expect(galleryInfo.validCount).toBe(3);
            expect(galleryInfo.blockedCount).toBe(1);
            expect(galleryInfo.hasJsImg).toBe(false);

            await maybeCaptureScreenshot(page, 'issue-231-gallery-grid.png');

            // Open lightbox on first gallery thumbnail
            await page.evalJson<boolean>(
              `(() => {
                const first = document.querySelector('[data-testid="schema-media-gallery-item"]');
                if (!first) return false;
                first.click();
                return true;
              })()`,
            );
            await sleep(120);

            const lightboxOpen = await page.evalJson<{
              present: boolean;
              counter: string | null;
            }>(
              `(() => ({
                present: Boolean(document.querySelector('[data-testid="schema-media-lightbox"]')),
                counter: document.querySelector('[data-testid="schema-media-lightbox-counter"]')?.textContent?.trim() ?? null,
              }))()`,
            );
            expect(lightboxOpen.present).toBe(true);
            expect(lightboxOpen.counter).toBe('1 / 3');

            await maybeCaptureScreenshot(page, 'issue-231-gallery-lightbox.png');

            // Navigate to next image in lightbox
            await page.evalJson<boolean>(
              `(() => {
                const nextBtn = document.querySelector('[data-testid="schema-media-lightbox-next"]');
                if (!nextBtn) return false;
                nextBtn.click();
                return true;
              })()`,
            );
            await sleep(80);
            const counterAfterNext = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="schema-media-lightbox-counter"]')?.textContent?.trim() ?? null`,
            );
            expect(counterAfterNext).toBe('2 / 3');

            // Close lightbox via Escape key
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await sleep(120);

            const lightboxClosed = await page.evalJson<boolean>(
              `!document.querySelector('[data-testid="schema-media-lightbox"]')`,
            );
            expect(lightboxClosed).toBe(true);

            // 5. Open ArtifactFocusModal (Focus View), open gallery lightbox inside it, verify Escape closes lightbox first
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.viz-ui-compare"] [data-testid="artifact-focus-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );
            await sleep(150);

            await page.evalJson<boolean>(
              `(() => {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                const tabs = modal ? Array.from(modal.querySelectorAll('[role="tab"]')) : [];
                if (tabs[1]) tabs[1].click();
                return Boolean(modal);
              })()`,
            );
            await sleep(100);

            await page.evalJson<boolean>(
              `(() => {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                const item = modal?.querySelector('[data-testid="schema-media-gallery-item"]');
                if (!item) return false;
                item.click();
                return true;
              })()`,
            );
            await sleep(100);

            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="schema-media-lightbox"]'))`,
              ),
            ).toBe(true);

            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await sleep(120);

            const afterFirstEsc = await page.evalJson<{
              lightboxOpen: boolean;
              focusOpen: boolean;
            }>(
              `(() => ({
                lightboxOpen: Boolean(document.querySelector('[data-testid="schema-media-lightbox"]')),
                focusOpen: Boolean(document.querySelector('[data-testid="artifact-focus-modal"]')),
              }))()`,
            );
            expect(afterFirstEsc.lightboxOpen).toBe(false);
            expect(afterFirstEsc.focusOpen).toBe(true);

            // Second Escape closes Focus modal
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27,
            });
            await sleep(120);
            expect(
              await page.evalJson<boolean>(
                `!document.querySelector('[data-testid="artifact-focus-modal"]')`,
              ),
            ).toBe(true);

            // 6. Verify 0 console / uncaught page errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 760, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
