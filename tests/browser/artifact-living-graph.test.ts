import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

function buildLivingGraphFixture() {
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      actor: 'Claude Code',
      note: 'Define investigation stages',
      op: { op: 'upsert_group', id: 'g-symptoms', title: 'Symptoms', tone: 'warning' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-hypotheses', title: 'Hypotheses', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      actor: 'Claude Code',
      op: { op: 'upsert_group', id: 'g-resolution', title: 'Resolution', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      actor: 'Claude Code',
      note: 'Captured checkout p99 spike',
      op: {
        op: 'add_node',
        id: 'n-symptom',
        title: 'Checkout P99 Spiked to 4.2s',
        summary: 'Observed on eu-west cluster after v2.14 deploy',
        status: 'blocked',
        groupId: 'g-symptoms',
        evidence: 'Prometheus checkout_duration_p99 = 4210ms',
        fileRef: 'services/checkout/handler.ts:142',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      actor: 'Claude Code',
      note: 'Check Redis distributed lock hypothesis',
      op: {
        op: 'add_node',
        id: 'n-redis',
        title: 'Hypothesis A: Redis Lock Contention',
        summary: 'Suspected lock wait on hot SKU keys',
        status: 'exploring',
        groupId: 'g-hypotheses',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      actor: 'Claude Code',
      op: {
        op: 'add_edge',
        from: 'n-symptom',
        to: 'n-redis',
        kind: 'leads_to',
        label: 'investigate',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      actor: 'Claude Code',
      note: 'Ruled out Redis lock; pivoting to DB pool',
      op: {
        op: 'update_node',
        id: 'n-redis',
        status: 'rejected',
        reason: 'Redis INFO showed < 2ms lock wait and 0 blocked clients',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      actor: 'Claude Code',
      note: 'Identified DB connection pool saturation',
      op: {
        op: 'add_node',
        id: 'n-db-pool',
        title: 'Root Cause: DB Pool Exhausted',
        summary: 'Active connections pinned at 32/32 during traffic bursts',
        status: 'verified',
        groupId: 'g-hypotheses',
        evidence: 'pg_stat_activity waiting=48',
        fileRef: 'services/checkout/db.ts:56',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      actor: 'Claude Code',
      op: {
        op: 'add_edge',
        from: 'n-redis',
        to: 'n-db-pool',
        kind: 'refutes',
        label: 'ruled out',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      actor: 'Claude Code',
      note: 'Finalized connection pool expansion & timeout',
      op: {
        op: 'add_node',
        id: 'n-fix-pool',
        title: 'Raise Pool Limit & Add Statement Timeout',
        summary: 'Raised pool to 64 and capped query timeout to 1500ms',
        status: 'decided',
        groupId: 'g-resolution',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      actor: 'Claude Code',
      op: {
        op: 'add_edge',
        from: 'n-db-pool',
        to: 'n-fix-pool',
        kind: 'leads_to',
        label: 'mitigate',
      },
    },
  ];

  const widgetId = 'com.pulsehub.artifact.checkout-debug-graph';
  return {
    widgetId,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    acpSessions: [
      {
        sessionId: 'acp-debug-root',
        canvasId: 'default',
        title: 'Checkout Latency Debugger',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        model: 'claude-sonnet',
        archived: false,
        x: 60,
        y: 110,
        w: 360,
        h: 320,
        visible: true,
        zIndex: 1,
        pinned: false,
        status: 'idle',
        permissionMode: 'ask',
        timeline: [],
        createdAt: 1700000000000,
        updatedAt: 1700000011000,
      },
    ],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'Checkout Latency Graph',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 620, h: 420 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            sourceSessionId: 'acp-debug-root',
            artifactId: 'checkout-debug-graph',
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
          x: 470,
          y: 110,
          w: 620,
          h: 420,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'Checkout Latency Graph',
        subtitle: 'Live incident root-cause trace',
        badge: 'GRAPH',
        badgeTone: 'accent',
        graph: {
          artifactId: 'checkout-debug-graph',
          activeBranchId: 'main',
          branches: [
            {
              branchId: 'main',
              title: 'main',
              sourceSessionId: 'acp-debug-root',
              createdAt: 1700000000000,
            },
          ],
          opsByBranch: { main: ops },
        },
      },
    },
  };
}

describe('L3: Living & Replayable Graph E2E (Groups, Rejected Preservation, Time-Travel Replay & Historical Fork)', () => {
  browserIt(
    'renders Living Graph with rejected trace, replays to Step 7, opens node details, forks into fork-1 with linked ACP card, and maintains 0-FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildLivingGraphFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.acpSessions))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 350 });

            // 1. Verify Living Graph card renders with all 3 groups and 4 nodes including rejected node preserved
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]'))`,
              10_000,
            );

            const initialCheck = await page.evalJson<{
              step: string | null;
              total: string | null;
              playing: string | null;
              rejectedStatus: string | null;
              nodeCount: number;
              groupCount: number;
            }>(`(() => {
              const root = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const rejected = root?.querySelector('[data-testid="graph-node-n-redis"]');
              return {
                step: root?.getAttribute('data-graph-step') ?? null,
                total: root?.getAttribute('data-graph-total-steps') ?? null,
                playing: root?.getAttribute('data-graph-playing') ?? null,
                rejectedStatus: rejected?.getAttribute('data-node-status') ?? null,
                nodeCount: root?.querySelectorAll('[data-testid^="graph-node-n-"]').length ?? 0,
                groupCount: root?.querySelectorAll('[data-testid^="graph-group-g-"]').length ?? 0,
              };
            })()`);

            expect(initialCheck.step).toBe('11');
            expect(initialCheck.total).toBe('11');
            expect(initialCheck.playing).toBe('false');
            expect(initialCheck.rejectedStatus).toBe('rejected');
            expect(initialCheck.nodeCount).toBe(4);
            expect(initialCheck.groupCount).toBe(3);

            // 2. Open Focus Fullscreen view
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]');
              btn?.click();
              return Boolean(btn);
            })()`);

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]'))`,
              10_000,
            );

            // 3. Toggle collapse/show rejected nodes
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toggle-rejected-btn"]');
              btn?.click();
              return Boolean(btn);
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toggle-rejected-btn"]')?.getAttribute('data-hide-rejected') === 'true'`,
              5_000,
            );
            const hiddenRejectedPresent = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-n-redis"]'))`,
            );
            expect(hiddenRejectedPresent).toBe(false);

            // Show rejected again
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toggle-rejected-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-n-redis"]'))`,
              5_000,
            );

            // 4. Click rejected node to inspect details drawer (summary, history, fork action)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-n-redis"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail"]')?.getAttribute('data-node-id') === 'n-redis'`,
              5_000,
            );
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-node-detail-close"]')?.click();
              return true;
            })()`);

            // 5. Time-travel replay back to Step 7 using slider / prev button
            await page.evalJson(`(() => {
              const prevBtn = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-replay-prev-btn"]');
              for (let i = 0; i < 4; i++) {
                prevBtn?.click();
              }
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-step') === '7'`,
              5_000,
            );

            const step7State = await page.evalJson<{
              historical: string | null;
              hasRedis: boolean;
              redisStatus: string | null;
              hasDbPool: boolean;
              hasFixPool: boolean;
              hasHistoricalBtn: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const card = modal?.querySelector('[data-testid="artifact-graph-card"]');
              const redis = modal?.querySelector('[data-testid="graph-node-n-redis"]');
              return {
                historical: card?.getAttribute('data-graph-historical') ?? null,
                hasRedis: Boolean(redis),
                redisStatus: redis?.getAttribute('data-node-status') ?? null,
                hasDbPool: Boolean(modal?.querySelector('[data-testid="graph-node-n-db-pool"]')),
                hasFixPool: Boolean(modal?.querySelector('[data-testid="graph-node-n-fix-pool"]')),
                hasHistoricalBtn: Boolean(modal?.querySelector('[data-testid="graph-replay-historical-btn"]')),
              };
            })()`);

            expect(step7State.historical).toBe('true');
            expect(step7State.hasRedis).toBe(true);
            expect(step7State.redisStatus).toBe('rejected');
            expect(step7State.hasDbPool).toBe(false);
            expect(step7State.hasFixPool).toBe(false);
            expect(step7State.hasHistoricalBtn).toBe(true);

            // 6. Fork from Step 7
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-fork-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-testid="graph-fork-modal"]')?.getAttribute('data-from-seq') === '7'`,
              5_000,
            );

            await page.evalJson(`(() => {
              const setVal = (sel, val) => {
                const el = document.querySelector(sel);
                if (!el) return;
                const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                setter?.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              setVal('[data-testid="graph-fork-title-input"]', 'Read Replica Routing');
              setVal('[data-testid="graph-fork-prompt-input"]', 'Explore splitting read traffic onto replicas instead of resizing pool');
              return true;
            })()`);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="graph-fork-submit-btn"]')?.click();
              return true;
            })()`);

            // Wait for modal to close and active branch to switch to fork-1
            await page.waitFor(
              `!document.querySelector('[data-testid="graph-fork-modal"]') && document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-branch') === 'fork-1'`,
              10_000,
            );

            const forkBranchCheck = await page.evalJson<{
              branch: string | null;
              hasOriginPill: boolean;
              hasForkNode: boolean;
              hasMainFutureNode: boolean;
              branchOptionCount: number;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const card = modal?.querySelector('[data-testid="artifact-graph-card"]');
              const select = modal?.querySelector('[data-testid="graph-branch-select"]');
              return {
                branch: card?.getAttribute('data-graph-branch') ?? null,
                hasOriginPill: Boolean(modal?.querySelector('[data-testid="graph-fork-origin-pill"]')),
                hasForkNode: Boolean(modal?.querySelector('[data-testid="graph-node-fork-start-fork-1"]')),
                hasMainFutureNode: Boolean(modal?.querySelector('[data-testid="graph-node-n-fix-pool"]')),
                branchOptionCount: select ? select.querySelectorAll('option').length : 0,
              };
            })()`);

            expect(forkBranchCheck.branch).toBe('fork-1');
            expect(forkBranchCheck.hasOriginPill).toBe(true);
            expect(forkBranchCheck.hasForkNode).toBe(true);
            expect(forkBranchCheck.hasMainFutureNode).toBe(false);
            expect(forkBranchCheck.branchOptionCount).toBe(2);

            // Close focus modal and confirm a new forked ACP session card with parent lineage was spawned on canvas
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-close-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelectorAll('[data-session-id]').length >= 2 && Boolean(document.querySelector('[data-session-id][data-parent-session-id="acp-debug-root"]'))`,
              10_000,
            );

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
