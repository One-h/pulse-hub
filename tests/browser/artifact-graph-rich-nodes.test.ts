import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const THEME_STORAGE_KEY = 'pulse-hub:theme-id';

// 2x2 valid raster PNG data URL (teal/blue pixel gradient)
const SAFE_RASTER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGNg+M/A8B8AAwcB/Z2W8dMAAAAASUVORK5CYII=';

function buildRichNodesGraphFixture() {
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-intake', title: '1. Order Intake', tone: 'accent' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-rules', title: '2. Multi-Case Rate Matrix', tone: 'warning' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-settlement', title: '3. Settlement & Checks', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      actor: 'Claude Code',
      note: 'Seed plain intake node',
      op: {
        op: 'add_node',
        id: 'n-intake',
        title: 'TAP Order Event',
        summary: 'Plain node keeping compact legacy bounds',
        status: 'verified',
        groupId: 'g-intake',
        fileRef: 'services/tap/intake.ts:42',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      actor: 'Claude Code',
      note: 'Add multi-case commission table + callout node',
      op: {
        op: 'add_node',
        id: 'n-rate-matrix',
        title: 'TAP Commission Split Matrix',
        summary: 'Rate tiers compared inline without fragmenting nodes',
        status: 'active',
        groupId: 'g-rules',
        evidence: 'Validated against 12,480 settled Q4 orders (0 discrepancy)',
        fileRef: 'services/billing/tap_split.rs:118',
        blocks: [
          {
            id: 'blk-matrix-table',
            type: 'table',
            label: 'Tier Split Matrix',
            columns: [
              { key: 'tier', label: 'Case' },
              { key: 'creator', label: 'Creator', align: 'right' },
              { key: 'platform', label: 'Platform', align: 'right' },
              { key: 'rule', label: 'Status', align: 'center' },
            ],
            rows: [
              {
                tier: 'Case A · Standard',
                creator: '80%',
                platform: '20%',
                rule: { text: 'Active', tone: 'success', badge: true },
              },
              {
                tier: 'Case B · VIP',
                creator: '85%',
                platform: '15%',
                rule: { text: 'Active', tone: 'accent', badge: true },
              },
              {
                tier: 'Case C · Enterprise',
                creator: '90%',
                platform: '10%',
                rule: { text: 'Cap', tone: 'warning', badge: true },
              },
              {
                tier: 'Case D · Promo 30d',
                creator: '92%',
                platform: '8%',
                rule: { text: 'Pilot', tone: 'muted', badge: true },
              },
            ],
          },
          {
            id: 'blk-matrix-callout',
            type: 'callout',
            title: 'Chargeback Reserve Applies to Case C/D',
            detail: '3% rolling reserve held for 14 days before payout.',
            badge: 'RISK',
            tone: 'warning',
          },
        ],
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      actor: 'Claude Code',
      note: 'Add KPI + bar_chart + progress node',
      op: {
        op: 'add_node',
        id: 'n-metrics',
        title: 'Channel GMV & Take Rate',
        summary: 'Live revenue distribution across commission tiers',
        status: 'verified',
        groupId: 'g-rules',
        blocks: [
          {
            type: 'row',
            gap: 'sm',
            children: [
              { type: 'kpi', label: 'Net GMV', value: '$148K', delta: '+16%', tone: 'success' },
              { type: 'kpi', label: 'Blended Fee', value: '15.8%', delta: '-0.9%', tone: 'accent' },
            ],
          },
          {
            type: 'bar_chart',
            label: 'GMV Share by Case',
            unit: '%',
            items: [
              { label: 'Case A', value: 46, tone: 'accent' },
              { label: 'Case B', value: 34, tone: 'success' },
              { label: 'Case C', value: 20, tone: 'warning' },
            ],
          },
          {
            type: 'progress',
            label: 'Auto-reconciliation Coverage',
            value: 94,
            max: 100,
            tone: 'success',
          },
        ],
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      actor: 'Claude Code',
      note: 'Add interactive tabs + checklist + markdown + image node',
      op: {
        op: 'add_node',
        id: 'n-settle',
        title: 'Settlement Gate & Evidence',
        summary: 'Interactive tabs, checklist & raster preview inside node',
        status: 'decided',
        groupId: 'g-settlement',
        evidence: 'Signed off by Billing & Risk automation pipeline',
        fileRef: 'services/billing/payout_gate.rs:204',
        blocks: [
          {
            id: 'blk-settle-tabs',
            type: 'tabs',
            defaultTab: 'tab-checks',
            tabs: [
              {
                id: 'tab-checks',
                label: 'Checklist',
                badge: '2/3',
                blocks: [
                  {
                    type: 'checklist',
                    label: 'Release Checks',
                    items: [
                      { id: 'c1', label: 'Tax withholding verified', checked: true },
                      { id: 'c2', label: 'Ledger dual-entry matched', checked: true },
                      { id: 'c3', label: 'T+1 payout batch queued', checked: false },
                    ],
                  },
                ],
              },
              {
                id: 'tab-notes',
                label: 'Notes & Preview',
                blocks: [
                  {
                    type: 'markdown',
                    content: '**Settlement window**: `T+1` UTC 08:00 with automatic retry.',
                  },
                  {
                    type: 'image',
                    src: SAFE_RASTER_PNG,
                    alt: 'Ledger verification badge',
                    caption: 'Snapshot verified',
                    height: 56,
                  },
                ],
              },
            ],
          },
          {
            type: 'grid',
            columns: 2,
            gap: 'xs',
            children: [
              { type: 'kpi', label: 'Batch SLA', value: '99.9%', tone: 'success' },
              { type: 'kpi', label: 'Hold Queue', value: '3', tone: 'warning' },
            ],
          },
        ],
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-intake', to: 'n-rate-matrix', kind: 'leads_to', label: 'match tier' },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-intake', to: 'n-metrics', kind: 'supports', label: 'telemetry' },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-rate-matrix', to: 'n-settle', kind: 'leads_to', label: 'payout' },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-metrics', to: 'n-settle', kind: 'supports', label: 'audit' },
    },
  ];

  const widgetId = 'com.pulsehub.artifact.tap-rich-nodes-graph';
  return {
    widgetId,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'TAP Commission Split Graph',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 780, h: 480 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            sourceSessionId: 'acp-rich-demo',
            artifactId: 'tap-rich-nodes-graph',
            version: 1,
          },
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
          widgetId,
          x: 120,
          y: 90,
          w: 780,
          h: 480,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'TAP Commission Split Graph',
        subtitle: 'Multi-case rate matrix with inline SchemaCard blocks',
        badge: 'GRAPH',
        badgeTone: 'accent',
        graph: {
          artifactId: 'tap-rich-nodes-graph',
          activeBranchId: 'main',
          branches: [
            {
              branchId: 'main',
              title: 'main',
              sourceSessionId: 'acp-rich-demo',
              createdAt: 1700000000000,
            },
          ],
          opsByBranch: { main: ops },
        },
      },
    },
  };
}

describe('L3: Living Graph Rich Nodes E2E (Embedded SchemaCard Blocks, Zero Overlap, Interaction Isolation & Themes)', () => {
  browserIt(
    'renders rich SchemaCard blocks inside nodes with zero overlap, isolates tab/checklist interactions, displays full inspector, and works in both Dark and Light themes',
    async () => {
      const captureScreenshots = process.env.CAPTURE_ISSUE_304_SCREENSHOTS === '1';
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildRichNodesGraphFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'obsidian');
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 350 });

            // 1. Wait for Living Graph card and open Focus mode for clear inspection
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]'))`,
              10_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]'))`,
              10_000,
            );
            await sleep(250);

            // 2. Verify rich blocks rendered inside nodes & zero DOM bounding-box overlap
            const geometryCheck = await page.evalJson<{
              nodeCount: number;
              richNodeCount: number;
              hasTable: boolean;
              hasCallout: boolean;
              hasBarChart: boolean;
              hasProgress: boolean;
              hasTabs: boolean;
              hasChecklist: boolean;
              hasKpi: boolean;
              overlaps: string[];
              plainW: number;
              tableW: number;
              plainH: number;
              tableH: number;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const nodes = Array.from(modal.querySelectorAll('.artifact-graph-node'));
              const rects = nodes.map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  id: el.getAttribute('data-node-id') || '',
                  left: r.left,
                  right: r.right,
                  top: r.top,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                };
              });
              const overlaps = [];
              for (let i = 0; i < rects.length; i += 1) {
                for (let j = i + 1; j < rects.length; j += 1) {
                  const a = rects[i];
                  const b = rects[j];
                  if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
                    overlaps.push(a.id + '<->' + b.id);
                  }
                }
              }
              const plain = rects.find((r) => r.id === 'n-intake');
              const table = rects.find((r) => r.id === 'n-rate-matrix');
              return {
                nodeCount: nodes.length,
                richNodeCount: nodes.filter((el) => el.getAttribute('data-has-blocks') === 'true').length,
                hasTable: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-rate-matrix"] table.schema-table')),
                hasCallout: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-rate-matrix"] [data-testid="schema-callout"]')),
                hasBarChart: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-metrics"] .schema-bar-chart-block')),
                hasProgress: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-metrics"] [role="progressbar"]')),
                hasTabs: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-settle"] [role="tablist"]')),
                hasChecklist: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-settle"] .schema-checklist-block')),
                hasKpi: Boolean(modal.querySelector('[data-testid="graph-node-blocks-n-metrics"] .schema-kpi-block')),
                overlaps,
                plainW: plain?.width ?? 0,
                tableW: table?.width ?? 0,
                plainH: plain?.height ?? 0,
                tableH: table?.height ?? 0,
              };
            })()`);

            expect(geometryCheck.nodeCount).toBe(4);
            expect(geometryCheck.richNodeCount).toBe(3);
            expect(geometryCheck.hasTable).toBe(true);
            expect(geometryCheck.hasCallout).toBe(true);
            expect(geometryCheck.hasBarChart).toBe(true);
            expect(geometryCheck.hasProgress).toBe(true);
            expect(geometryCheck.hasTabs).toBe(true);
            expect(geometryCheck.hasChecklist).toBe(true);
            expect(geometryCheck.hasKpi).toBe(true);
            expect(geometryCheck.overlaps).toEqual([]);
            expect(geometryCheck.tableW).toBeGreaterThan(geometryCheck.plainW);
            expect(geometryCheck.tableH).toBeGreaterThan(geometryCheck.plainH);

            // 3. Interaction isolation: clicking a tab inside n-settle switches tab content
            //    WITHOUT opening node detail drawer or altering pan/zoom
            const beforePanX = await page.evalJson<string | null>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const card = modal.querySelector('[data-testid="artifact-graph-card"]');
              const panX = card.getAttribute('data-graph-pan-x');
              const tabBtn = modal.querySelector('[data-testid="graph-node-blocks-n-settle"] [role="tab"][data-tab-id="tab-notes"]');
              tabBtn.click();
              return panX;
            })()`);

            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-blocks-n-settle"] [role="tabpanel"]')?.getAttribute('data-active-tab-id') === 'tab-notes'`,
              5_000,
            );

            const tabSwitchResult = await page.evalJson<{
              afterPanX: string | null;
              activeTabAfter: string | null;
              hasMarkdownAfter: boolean;
              hasImageAfter: boolean;
              detailOpenedUnexpectedly: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const card = modal.querySelector('[data-testid="artifact-graph-card"]');
              const panel = modal.querySelector('[data-testid="graph-node-blocks-n-settle"] [role="tabpanel"]');
              return {
                afterPanX: card.getAttribute('data-graph-pan-x'),
                activeTabAfter: panel?.getAttribute('data-active-tab-id') ?? null,
                hasMarkdownAfter: Boolean(panel?.querySelector('.schema-markdown-block')),
                hasImageAfter: Boolean(panel?.querySelector('img.schema-image-el')),
                detailOpenedUnexpectedly: Boolean(modal.querySelector('[data-testid="graph-node-detail"]')),
              };
            })()`);

            expect(tabSwitchResult.activeTabAfter).toBe('tab-notes');
            expect(tabSwitchResult.hasMarkdownAfter).toBe(true);
            expect(tabSwitchResult.hasImageAfter).toBe(true);
            expect(tabSwitchResult.detailOpenedUnexpectedly).toBe(false);
            expect(tabSwitchResult.afterPanX).toBe(beforePanX);

            // Switch back to Checklist tab & toggle an unchecked checkbox without selecting the node
            await page.evalJson(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              modal.querySelector('[data-testid="graph-node-blocks-n-settle"] [role="tab"][data-tab-id="tab-checks"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-blocks-n-settle"] [role="tabpanel"]')?.getAttribute('data-active-tab-id') === 'tab-checks'`,
              5_000,
            );
            await page.evalJson(`(() => {
              const boxes = document.querySelectorAll('[data-testid="artifact-focus-modal"] [data-testid="graph-node-blocks-n-settle"] input[type="checkbox"]');
              boxes[2]?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelectorAll('[data-testid="artifact-focus-modal"] [data-testid="graph-node-blocks-n-settle"] input[type="checkbox"]')[2]?.checked)`,
              5_000,
            );

            const checklistToggle = await page.evalJson<{
              checkedAfter: boolean;
              detailOpenedUnexpectedly: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const boxes = modal.querySelectorAll('[data-testid="graph-node-blocks-n-settle"] input[type="checkbox"]');
              return {
                checkedAfter: Boolean(boxes[2]?.checked),
                detailOpenedUnexpectedly: Boolean(modal.querySelector('[data-testid="graph-node-detail"]')),
              };
            })()`);

            expect(checklistToggle.checkedAfter).toBe(true);
            expect(checklistToggle.detailOpenedUnexpectedly).toBe(false);

            // Capture unobstructed Dark Theme panoramic screenshot showing all 3 groups & rich nodes
            if (captureScreenshots) {
              fs.mkdirSync(path.resolve(process.cwd(), 'test-results'), { recursive: true });
              const panoShot = (await page.cdp.send('Page.captureScreenshot', {
                format: 'png',
              })) as { data: string };
              fs.writeFileSync(
                path.resolve(process.cwd(), 'test-results/issue-304-dark-panoramic.png'),
                Buffer.from(panoShot.data, 'base64'),
              );
            }

            // 4. Click rich node header to open Inspector Detail Drawer and verify full-size blocks + evidence + fileRef
            await page.evalJson(`(() => {
              const titleEl = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-n-rate-matrix"] .artifact-graph-node-title');
              titleEl?.click();
              return true;
            })()`);

            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail"]')?.getAttribute('data-node-id') === 'n-rate-matrix'`,
              5_000,
            );
            await sleep(220);

            const detailCheck = await page.evalJson<{
              hasDetailBlocks: boolean;
              detailTableRows: number;
              hasCalloutInDetail: boolean;
              detailText: string;
            }>(`(() => {
              const detail = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail"]');
              const blocksEl = detail?.querySelector('[data-testid="graph-node-detail-blocks"]');
              return {
                hasDetailBlocks: Boolean(blocksEl),
                detailTableRows: blocksEl?.querySelectorAll('tbody tr').length ?? 0,
                hasCalloutInDetail: Boolean(blocksEl?.querySelector('[data-testid="schema-callout"]')),
                detailText: detail?.textContent ?? '',
              };
            })()`);

            expect(detailCheck.hasDetailBlocks).toBe(true);
            expect(detailCheck.detailTableRows).toBe(4);
            expect(detailCheck.hasCalloutInDetail).toBe(true);
            expect(detailCheck.detailText).toContain('services/billing/tap_split.rs:118');
            expect(detailCheck.detailText).toContain('12,480');

            // Capture Dark Theme screenshot if requested
            if (captureScreenshots) {
              fs.mkdirSync(path.resolve(process.cwd(), 'test-results'), { recursive: true });
              const darkShot = (await page.cdp.send('Page.captureScreenshot', {
                format: 'png',
              })) as { data: string };
              fs.writeFileSync(
                path.resolve(process.cwd(), 'test-results/issue-304-dark-rich-graph.png'),
                Buffer.from(darkShot.data, 'base64'),
              );
            }

            // 5. Switch to Light theme ('paper') and verify readability + zero overlap in TB direction too
            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'paper');
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 350 });

            await page.waitFor(
              `document.documentElement.dataset.theme === 'paper' && Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]'))`,
              10_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]'))`,
              10_000,
            );

            // Open inspector for n-rate-matrix in Light theme
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-n-rate-matrix"] .artifact-graph-node-title')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail"]')?.getAttribute('data-node-id') === 'n-rate-matrix'`,
              5_000,
            );
            await sleep(220);

            if (captureScreenshots) {
              const lightShot = (await page.cdp.send('Page.captureScreenshot', {
                format: 'png',
              })) as { data: string };
              fs.writeFileSync(
                path.resolve(process.cwd(), 'test-results/issue-304-light-rich-graph.png'),
                Buffer.from(lightShot.data, 'base64'),
              );
            }

            // Also toggle layout direction to TB and verify zero overlaps
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail-close"]')?.click();
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-direction-btn"]')?.click();
              return true;
            })()`);
            await sleep(320);

            const tbOverlaps = await page.evalJson<string[]>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const rects = Array.from(modal.querySelectorAll('.artifact-graph-node')).map((el) => {
                const r = el.getBoundingClientRect();
                return { id: el.getAttribute('data-node-id') || '', left: r.left, right: r.right, top: r.top, bottom: r.bottom };
              });
              const overlaps = [];
              for (let i = 0; i < rects.length; i += 1) {
                for (let j = i + 1; j < rects.length; j += 1) {
                  const a = rects[i];
                  const b = rects[j];
                  if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
                    overlaps.push(a.id + '<->' + b.id);
                  }
                }
              }
              return overlaps;
            })()`);

            expect(tbOverlaps).toEqual([]);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 860 } },
        );
      });
    },
    60_000,
  );
});
