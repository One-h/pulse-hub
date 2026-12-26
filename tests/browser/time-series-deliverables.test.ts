import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_SERIES_KEY = 'pulse-hub:preview:artifact-series';
const PREVIEW_THEME_KEY = 'pulse-hub:theme-mode';

async function captureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  if (process.env.CAPTURE_EVIDENCE !== '1') return;
  const dir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(dir, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', { format: 'png' })) as {
    data?: string;
  };
  if (result?.data) {
    fs.writeFileSync(path.join(dir, filename), Buffer.from(result.data, 'base64'));
  }
}

const DIGEST_WIDGET = {
  manifest: {
    schemaVersion: '1.0',
    id: 'com.pulsehub.artifact.daily-repo-digest',
    name: '每日仓库巡检简报',
    version: '0.10.0',
    author: 'acp:canvas_deliver',
    renderer: 'schema',
    defaultSize: { w: 540, h: 420 },
    topics: [],
    sources: [],
    permissions: { network: [], commands: [] },
    configSchema: {},
    actions: [],
    allowAiRead: true,
    artifact: {
      kind: 'rich',
      artifactId: 'daily-repo-digest',
      version: 10,
      scheduleId: 'sched-daily-digest',
      seriesKey: 'daily-repo-digest',
    },
  },
  logicJs: 'export function toContext(state) { return state; }',
  viewJs: 'export function render() { return false; }',
  viewHtml: null,
};

const DIGEST_STATE = {
  title: '每日仓库巡检简报',
  subtitle: 'CI 通过率较上期提升 3.2%，待审 PR 减少 2 个',
  badge: 'HEALTHY',
  badgeTone: 'success',
  blocks: [
    {
      type: 'kpi',
      columns: 3,
      items: [
        { id: 'open-prs', label: '待审 PR', value: 5, delta: '-2', deltaTone: 'success' },
        { id: 'ci-pass', label: 'CI 通过率', value: 97.4, unit: '%', delta: '+3.2%', deltaTone: 'success' },
        { id: 'review-h', label: '平均评审耗时', value: 4.2, unit: 'h', delta: '-1.1h', deltaTone: 'success' },
      ],
    },
    {
      type: 'progress',
      id: 'coverage',
      label: '关键路径覆盖率',
      value: 91,
      max: 100,
      showPercent: true,
      tone: 'success',
    },
    {
      type: 'markdown',
      content: '### 今日亮点\n\n- 连续 3 日零回归告警\n- 已自动清理 4 个过期分支',
    },
  ],
};

const BASE_TS = Date.UTC(2026, 11, 17, 1, 0, 0);
const DAY_MS = 86_400_000;
const SERIES_SNAPSHOTS = {
  'daily-repo-digest': [
    { prs: 12, ci: 88.2, review: 7.4, cov: 84, note: '积压较多，2 条 flaky 测试触发重跑。' },
    { prs: 11, ci: 89.5, review: 6.9, cov: 85, note: '修复 Windows 路径编码差异。' },
    { prs: 13, ci: 86.1, review: 8.1, cov: 85, note: '发版前集中合入，CI 排队峰值出现。' },
    { prs: 9, ci: 91.0, review: 6.2, cov: 87, note: '开启分片缓存，构建时长下降 22%。' },
    { prs: 8, ci: 92.4, review: 5.8, cov: 88, note: '第 5 期基线：稳定性明显回升，仅 1 个待办 PR 阻塞。' },
    { prs: 10, ci: 90.8, review: 6.0, cov: 88, note: '新增 3 个边界回归用例。' },
    { prs: 8, ci: 93.1, review: 5.5, cov: 89, note: '清理旧缓存，内存峰值保持 132 MB。' },
    { prs: 7, ci: 93.9, review: 5.4, cov: 90, note: '所有端到端冒烟绿灯通过。' },
    { prs: 7, ci: 94.2, review: 5.3, cov: 90, note: '前一期快照：待审 PR 稳定在 7 个，通过率 94.2%。' },
    { prs: 5, ci: 97.4, review: 4.2, cov: 91, note: 'CI 通过率较上期提升 3.2%，待审 PR 减少 2 个。' },
  ].map((row, idx) => ({
    seq: idx + 1,
    seriesKey: 'daily-repo-digest',
    artifactId: 'daily-repo-digest',
    widgetId: 'com.pulsehub.artifact.daily-repo-digest',
    scheduleId: 'sched-daily-digest',
    version: idx + 1,
    title: '每日仓库巡检简报',
    summary: row.note,
    metrics: [
      { key: 'kpi:open-prs', label: '待审 PR', value: row.prs, unit: null, kind: 'kpi' },
      { key: 'kpi:ci-pass', label: 'CI 通过率', value: row.ci, unit: '%', kind: 'kpi' },
      { key: 'kpi:review-h', label: '平均评审耗时', value: row.review, unit: 'h', kind: 'kpi' },
      { key: 'progress:coverage', label: '关键路径覆盖率', value: row.cov, unit: '%', kind: 'progress' },
    ],
    recordedAt: BASE_TS + idx * DAY_MS,
  })),
};

describe('L2/L3: Real Browser Time-Series Deliverables Trend View & Baseline Switch', () => {
  browserIt(
    'toggles artifact card trend view, switches 7/30 window & line/bar chart, inspects historical snapshot, and configures schedule baseline switch with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await page.evalJson(`(() => {
              const widgets = ${JSON.stringify([DIGEST_WIDGET])};
              const states = ${JSON.stringify({ 'com.pulsehub.artifact.daily-repo-digest': DIGEST_STATE })};
              const layoutsRaw = window.localStorage.getItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)});
              const layouts = layoutsRaw ? JSON.parse(layoutsRaw) : { default: [] };
              const defaultItems = Array.isArray(layouts.default) ? layouts.default : [];
              if (!defaultItems.some((item) => item.widgetId === 'com.pulsehub.artifact.daily-repo-digest')) {
                defaultItems.push({
                  canvasId: 'default',
                  widgetId: 'com.pulsehub.artifact.daily-repo-digest',
                  x: 80,
                  y: 72,
                  w: 600,
                  h: 500,
                  visible: true,
                  zIndex: 5,
                  pinned: false,
                });
              }
              layouts.default = defaultItems;
              window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(widgets));
              window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(states));
              window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(layouts));
              window.localStorage.setItem(${JSON.stringify(PREVIEW_SERIES_KEY)}, JSON.stringify(${JSON.stringify(SERIES_SNAPSHOTS)}));
              window.localStorage.setItem(${JSON.stringify(PREVIEW_THEME_KEY)}, 'dark');
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 900 });

            // 1. Trend toggle button appears with count 10
            const toggleText = await page.evalJson<string>(`(() => {
              const btn = document.querySelector('[data-testid="artifact-trend-toggle-btn"]');
              return btn?.textContent ?? '';
            })()`);
            expect(toggleText).toContain('10');

            // 2. Click "趋势" to open Trend View
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-trend-toggle-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 350));

            const panelState7 = await page.evalJson<{
              metricsCount: number;
              chipsCount: number;
              deltas: string[];
            }>(`(() => {
              const panel = document.querySelector('[data-testid="artifact-series-trend-panel"]');
              const metrics = panel?.querySelectorAll('[data-testid="artifact-series-metric-card"]') ?? [];
              const chips = panel?.querySelectorAll('[data-testid="artifact-series-period-chip"]') ?? [];
              const deltas = Array.from(panel?.querySelectorAll('[data-testid="artifact-series-delta-badge"]') ?? []).map((el) => el.textContent ?? '');
              return { metricsCount: metrics.length, chipsCount: chips.length, deltas };
            })()`);
            expect(panelState7.metricsCount).toBe(4);
            expect(panelState7.chipsCount).toBe(7);
            expect(panelState7.deltas.some((d) => d.includes('+3.2%'))).toBe(true);
            expect(panelState7.deltas.some((d) => d.includes('-2'))).toBe(true);

            // 3. Switch to Last 30 periods (all 10 snapshots appear) & inspect historical node #5
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-series-range-30"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const chips30 = await page.evalJson<number>(
              `document.querySelectorAll('[data-testid="artifact-series-period-chip"]').length`,
            );
            expect(chips30).toBe(10);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-series-period-chip"][data-seq="5"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const summarySeq5 = await page.evalJson<string>(
              `document.querySelector('[data-testid="artifact-series-snapshot-summary"]')?.textContent ?? ''`,
            );
            expect(summarySeq5).toContain('第 5 期基线');

            await captureScreenshot(page, 'issue-475-trend-card-dark.png');

            // 4. Switch to bar chart variant & back to Latest view before opening Settings
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-series-variant-bar"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            const variantAttr = await page.evalJson<string>(
              `document.querySelector('[data-testid="artifact-series-trend-panel"]')?.getAttribute('data-series-variant') ?? ''`,
            );
            expect(variantAttr).toBe('bar');

            // 5. Switch to real Light theme via Appearance tab, capture light trend & light schedule baseline
            const switchedLight = await page.evalJson<boolean>(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
                  setTimeout(() => {
                    const lightBtn = Array.from(document.querySelectorAll('.theme-option')).find((el) =>
                      /晨纸|纸白|浅色|Paper|Light/i.test(el.textContent ?? ''),
                    );
                    const found = Boolean(lightBtn);
                    lightBtn?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="settings-close-btn"], .modal-close-btn, .settings-close-btn')?.click();
                      setTimeout(() => resolve(found), 200);
                    }, 150);
                  }, 150);
                }, 150);
              });
            })()`);
            expect(switchedLight).toBe(true);
            await captureScreenshot(page, 'issue-475-trend-card-light.png');

            // 6. Toggle back to Latest view, switch back to Dark theme via Settings for dark schedule screenshot
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-trend-toggle-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="rich-artifact-view"]'))`,
              ),
            ).toBe(true);

            // 7. Create an active ACP card, open Settings -> Notifications -> Schedules, toggle Baseline switch (light)
            const sessionId = await page.evalJson<string>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const cwdInput = document.querySelector('[data-testid="acp-cwd-input"]');
                  const submit = document.querySelector('.add-card-acp-section button[type="submit"]');
                  if (!cwdInput || !submit) {
                    reject(new Error('missing ACP add form'));
                    return;
                  }
                  setVal(cwdInput, '/tmp/projects/daily-digest');
                  submit.click();
                  setTimeout(() => {
                    const card = document.querySelector('.acp-session-card');
                    resolve(card?.getAttribute('data-session-id') ?? '');
                  }, 150);
                }, 100);
              });
            })()`);
            expect(sessionId).toBeTruthy();

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-schedules"]')?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="schedules-new-btn"]')?.click();
                      setTimeout(() => resolve(true), 150);
                    }, 150);
                  }, 150);
                }, 150);
              });
            })()`);

            await page.evalJson(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              setInput(document.querySelector('[data-testid="schedule-name-input"]'), '每日仓库巡检');
              setInput(document.querySelector('[data-testid="schedule-time-input"]'), '09:00');
              const bindCheck = document.querySelector('[data-testid="schedule-quick-bind-checkbox"]');
              if (bindCheck && !bindCheck.checked) bindCheck.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const sessEl = document.querySelector('[data-testid="schedule-quick-bind-session-select"]');
                  if (sessEl) setSelect(sessEl, ${JSON.stringify(sessionId)});
                  const baseCheck = document.querySelector('[data-testid="schedule-quick-bind-baseline-checkbox"]');
                  if (baseCheck && !baseCheck.checked) baseCheck.click();
                  setTimeout(() => {
                    baseCheck?.scrollIntoView({ block: 'center' });
                    resolve(Boolean(baseCheck?.checked));
                  }, 100);
                }, 100);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await captureScreenshot(page, 'issue-475-schedule-baseline-light.png');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="schedule-save-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const baselineChipText = await page.evalJson<string>(
              `document.querySelector('[data-testid="schedule-baseline-chip"]')?.textContent ?? ''`,
            );
            expect(baselineChipText).toMatch(/含基线对比|Baseline on/);

            // Switch back to Dark theme and capture saved schedule list with baseline chip
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const darkBtn = Array.from(document.querySelectorAll('.theme-option')).find((el) =>
                    /午夜|暗色|深色|Midnight|Dark/i.test(el.textContent ?? ''),
                  );
                  darkBtn?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="notif-subtab-schedules"]')?.click();
                      setTimeout(() => resolve(true), 150);
                    }, 150);
                  }, 150);
                }, 150);
              });
            })()`);
            await captureScreenshot(page, 'issue-475-schedule-baseline-dark.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 920, deviceScaleFactor: 2 } },
        );
      });
    },
    35_000,
  );
});
