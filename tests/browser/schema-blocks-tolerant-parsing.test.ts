import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const CAPTURE_PHASE = process.env.PULSE_HUB_CAPTURE_418?.trim() || '';

const OBSERVER_CARD_STATE = {
  title: '需求开发状态核查',
  subtitle: 'observer-acp-32a462b9 · 4 项积木容错回归样例',
  badge: '核查中',
  badgeTone: 'warning',
  blocks: [
    {
      type: 'kpi',
      columns: 2,
      items: [
        { label: 'REQ-000036', value: '未开发', tone: 'warning' },
        { label: 'REQ-000037', value: 'V1已上main', tone: 'info' },
      ],
    },
    {
      type: 'table',
      columns: ['需求', '当前阶段', '版本对齐', '待处理任务'],
      rows: [
        ['REQ-000036', 'draft_plan: pending', '未进入开发', '待生成技术方案'],
        ['REQ-000037', 'delivered', 'V1已上main', '按需补齐 V2 回归'],
      ],
    },
    {
      type: 'checklist',
      label: '核查要点',
      items: [
        { checked: true, text: 'REQ-000036 已确认处于 draft_plan: pending' },
        { done: false, text: 'REQ-000037 已对齐 V1 已上 main 状态' },
      ],
    },
    {
      type: 'callout',
      title: '关键约束提示',
      tone: 'warning',
      text: '1. 默认跨项目可见范围未放开：需按授权范围逐项确认。\\n2. 自动化测试仍为 V1 口径：需同步更新回归用例。',
    },
  ],
};

async function capturePng(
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

describe('L3: SchemaCard Tolerant Parsing Browser E2E (Issue #418)', () => {
  browserIt(
    'renders observer-acp-32a462b9 tolerant blocks cleanly (2-col KPI, string-col table, text/done checklist interaction, real newline breaks) with zero console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Issue 418 QA', sortOrder: 0 }],
              packages: [
                {
                  manifest: {
                    schemaVersion: '1.0',
                    id: 'com.pulsehub.artifact.observer-acp-32a462b9',
                    name: '需求开发状态核查',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 620, h: 560 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'rich',
                      artifactId: 'observer-acp-32a462b9',
                      version: 1,
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: 'export function render() { return false; }',
                  viewHtml: null,
                },
              ],
              states: {
                'com.pulsehub.artifact.observer-acp-32a462b9': OBSERVER_CARD_STATE,
              },
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.observer-acp-32a462b9',
                    x: 80,
                    y: 72,
                    w: 620,
                    h: 560,
                    visible: true,
                    zIndex: 1,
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

            if (CAPTURE_PHASE === 'after') {
              await capturePng(page, 'issue-418-after.png');
            }

            const inspection = await page.evalJson<{
              cardText: string;
              kpiCount: number;
              kpiGridCols: string;
              kpiHasAccentValue: boolean;
              tableHeaders: string[];
              tableCellCount: number;
              checklistLabels: string[];
              checklistCountText: string;
              calloutDetailText: string;
              calloutDetailHeight: number;
              calloutWhiteSpace: string;
            }>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.observer-acp-32a462b9"]');
                const kpiItems = Array.from(card.querySelectorAll('[data-testid="schema-kpi-item"]'));
                const kpiGrid = card.querySelector('[data-testid="schema-kpi-grid"]');
                const kpiGridCols = kpiGrid ? getComputedStyle(kpiGrid).gridTemplateColumns : '';
                const kpiHasAccentValue = Boolean(card.querySelector('.schema-kpi-value.schema-value-accent'));

                const tableHeaders = Array.from(card.querySelectorAll('.schema-table thead th')).map((el) => (el.textContent || '').trim());
                const tableCellCount = card.querySelectorAll('.schema-table tbody td').length;

                const checklistLabels = Array.from(card.querySelectorAll('.schema-checklist-label')).map((el) => (el.textContent || '').trim());
                const checklistCountText = (card.querySelector('.schema-checklist-count')?.textContent || '').trim();

                const calloutDetail = card.querySelector('[data-testid="schema-callout-detail"]');
                const calloutDetailText = calloutDetail ? calloutDetail.innerText : '';
                const calloutDetailHeight = calloutDetail ? calloutDetail.getBoundingClientRect().height : 0;
                const calloutWhiteSpace = calloutDetail ? getComputedStyle(calloutDetail).whiteSpace : '';

                return {
                  cardText: card.innerText || '',
                  kpiCount: kpiItems.length,
                  kpiGridCols,
                  kpiHasAccentValue,
                  tableHeaders,
                  tableCellCount,
                  checklistLabels,
                  checklistCountText,
                  calloutDetailText,
                  calloutDetailHeight,
                  calloutWhiteSpace,
                };
              })()`,
            );

            // Zero hardcoded English error
            expect(inspection.cardText).not.toContain('Invalid table columns');

            // 1. KPI group rendered in 2 columns with accent tone alias
            expect(inspection.kpiCount).toBe(2);
            expect(inspection.kpiGridCols.trim().split(/\s+/).length).toBe(2);
            expect(inspection.kpiHasAccentValue).toBe(true);

            // 2. Table headers & rows rendered
            expect(inspection.tableHeaders).toEqual(['需求', '当前阶段', '版本对齐', '待处理任务']);
            expect(inspection.tableCellCount).toBe(8);

            // 3. Checklist items rendered & interactive toggle works on done-backed item
            expect(inspection.checklistLabels).toEqual([
              'REQ-000036 已确认处于 draft_plan: pending',
              'REQ-000037 已对齐 V1 已上 main 状态',
            ]);
            expect(inspection.checklistCountText).toBe('1/2');

            // 4. Callout newline rendered as 2 visual lines without literal \n2.
            expect(inspection.calloutDetailText).not.toContain('\\n2.');
            expect(inspection.calloutDetailText).toContain('\n2.');
            expect(inspection.calloutWhiteSpace).toBe('pre-line');
            expect(inspection.calloutDetailHeight).toBeGreaterThan(28);

            // Toggle second checklist item (originally `done: false`) and verify persistence
            await page.evalJson<boolean>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.observer-acp-32a462b9"]');
                const items = card.querySelectorAll('.schema-checklist-item');
                items[1].click();
                return true;
              })()`,
            );
            await sleep(220);

            const afterToggle = await page.evalJson<{
              countText: string;
              secondChecked: boolean;
              persistedChecked: unknown;
              persistedDone: unknown;
            }>(
              `(() => {
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.observer-acp-32a462b9"]');
                const countText = (card.querySelector('.schema-checklist-count')?.textContent || '').trim();
                const inputs = card.querySelectorAll('.schema-checklist-input');
                const statesRaw = window.localStorage.getItem(${JSON.stringify(PREVIEW_STATES_KEY)}) || '{}';
                const states = JSON.parse(statesRaw);
                const checklist = states['com.pulsehub.artifact.observer-acp-32a462b9']?.blocks?.[2];
                return {
                  countText,
                  secondChecked: Boolean(inputs[1]?.checked),
                  persistedChecked: checklist?.items?.[1]?.checked,
                  persistedDone: checklist?.items?.[1]?.done,
                };
              })()`,
            );

            expect(afterToggle.countText).toBe('2/2');
            expect(afterToggle.secondChecked).toBe(true);
            expect(afterToggle.persistedChecked).toBe(true);
            expect(afterToggle.persistedDone).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
  );
});
