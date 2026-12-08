import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

function buildGraphV2Fixture() {
  const widgetId = 'com.pulsehub.artifact.living-graph-v2-demo';
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      actor: 'Antigravity',
      note: 'Establish investigation stages',
      op: { op: 'upsert_group', id: 'g-scope', title: 'Scoping', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-design', title: 'Architecture', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-verify', title: 'Verification', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      actor: 'Antigravity',
      note: 'Captured card clipping & chrome overhead',
      op: {
        op: 'add_node',
        id: 'n-audit',
        title: 'Audit Card Overflow',
        summary: '560x420 card clips wide multi-group flows at 100% scale',
        status: 'verified',
        groupId: 'g-scope',
        fileRef: 'src/components/ArtifactGraphCard.tsx:180',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-autofit',
        title: 'Auto-Fit & Smooth Pan',
        summary: 'ResizeObserver fit transform + drag pan without canvas conflict',
        status: 'verified',
        groupId: 'g-design',
        fileRef: 'src/canvas-runtime/artifactGraph.ts:520',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-chrome',
        title: 'Minimal Chrome & Strip',
        summary: 'Hide single-branch toolbar and collapse replay strip',
        status: 'active',
        groupId: 'g-design',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      actor: 'Antigravity',
      op: {
        op: 'add_node',
        id: 'n-sibling',
        title: 'Theme Token Polish',
        summary: 'Independent sibling task outside primary causal path',
        status: 'exploring',
        groupId: 'g-scope',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-audit',
        to: 'n-autofit',
        kind: 'leads_to',
        label: 'fit viewport',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-audit',
        to: 'n-chrome',
        kind: 'spawns',
        label: 'slim chrome',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      actor: 'Antigravity',
      note: 'Validate end-to-end visual quality',
      op: {
        op: 'add_node',
        id: 'n-verify',
        title: 'Browser E2E & Visual Proof',
        summary: 'Verify zero scrollbars, causal chain & 0-FPS idle',
        status: 'decided',
        groupId: 'g-verify',
        fileRef: 'tests/browser/artifact-graph-v2.test.ts:1',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-autofit',
        to: 'n-verify',
        kind: 'supports',
        label: 'verified',
      },
    },
  ];

  return {
    widgetId,
    ops,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'Living Graph 2.0',
          version: '0.2.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 560, h: 420 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            artifactId: 'living-graph-v2-demo',
            version: 2,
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
          y: 100,
          w: 560,
          h: 420,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'Living Graph 2.0',
        subtitle: 'Auto-fit, minimal chrome & causal highlight',
        graph: {
          artifactId: 'living-graph-v2-demo',
          activeBranchId: 'main',
          branches: [
            {
              branchId: 'main',
              title: 'main',
              createdAt: 1700000000000,
            },
          ],
          opsByBranch: { main: ops },
        },
      },
    },
  };
}

describe('L3: Living Graph 2.0 Browser E2E (Auto-Fit, Minimal Chrome, Drag-Pan, LR/TB, Causal Chain & FileRef Copy)', () => {
  browserIt(
    'auto-fits multi-group card, adapts on incremental growth, isolates drag-pan, toggles chrome/direction/replay, highlights causal chains, copies fileRef, and opens focus on double-click',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildGraphV2Fixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 350 });

            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]'))`,
              10_000,
            );

            // Wait for ResizeObserver to settle Auto-Fit scale < 1
            await page.waitFor(
              `(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
                const scale = Number(card?.getAttribute('data-graph-scale') ?? '1');
                return card?.getAttribute('data-graph-auto-fit') === 'true' && scale > 0.25 && scale < 0.99;
              })()`,
              8_000,
            );

            // 1. Verify minimal card chrome, collapsed replay strip, capsule edge labels, and full-graph fit
            const initial = await page.evalJson<{
              minimalChrome: string | null;
              hasFullToolbar: boolean;
              hasMinimalBadge: boolean;
              hasCollapsedReplay: boolean;
              hasFullReplayBar: boolean;
              autoFit: string | null;
              scale: number;
              stageOverflow: string;
              capsuleLabelCount: number;
              allNodesInsideStage: boolean;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const stage = card?.querySelector('[data-testid="graph-stage"]');
              const stageRect = stage?.getBoundingClientRect();
              const nodes = Array.from(card?.querySelectorAll('[data-testid^="graph-node-n-"]') ?? []);
              const allInside = Boolean(stageRect) && nodes.length === 5 && nodes.every((n) => {
                const r = n.getBoundingClientRect();
                return (
                  r.left >= stageRect.left - 2 &&
                  r.right <= stageRect.right + 2 &&
                  r.top >= stageRect.top - 2 &&
                  r.bottom <= stageRect.bottom + 2
                );
              });
              return {
                minimalChrome: card?.getAttribute('data-graph-minimal-chrome') ?? null,
                hasFullToolbar: Boolean(card?.querySelector('[data-testid="graph-toolbar"]')),
                hasMinimalBadge: Boolean(card?.querySelector('[data-testid="graph-minimal-badge"]')),
                hasCollapsedReplay: Boolean(card?.querySelector('[data-testid="graph-replay-collapsed"]')),
                hasFullReplayBar: Boolean(card?.querySelector('[data-testid="graph-replay-bar"]')),
                autoFit: card?.getAttribute('data-graph-auto-fit') ?? null,
                scale: Number(card?.getAttribute('data-graph-scale') ?? '0'),
                stageOverflow: stage ? getComputedStyle(stage).overflow : '',
                capsuleLabelCount: card?.querySelectorAll('.artifact-graph-edge-label-bg').length ?? 0,
                allNodesInsideStage: allInside,
              };
            })()`);

            expect(initial.minimalChrome).toBe('true');
            expect(initial.hasFullToolbar).toBe(false);
            expect(initial.hasMinimalBadge).toBe(true);
            expect(initial.hasCollapsedReplay).toBe(true);
            expect(initial.hasFullReplayBar).toBe(false);
            expect(initial.autoFit).toBe('true');
            expect(initial.scale).toBeLessThan(1);
            expect(initial.stageOverflow).toBe('hidden');
            expect(initial.capsuleLabelCount).toBeGreaterThanOrEqual(3);
            expect(initial.allNodesInsideStage).toBe(true);

            // 2. Verify incremental growth while Auto-Fit is locked automatically rescales to fit new group
            await page.evalJson(`(() => {
              const states = JSON.parse(localStorage.getItem(${JSON.stringify(PREVIEW_STATES_KEY)}) || '{}');
              const cur = states[${JSON.stringify(fixture.widgetId)}];
              cur.graph.opsByBranch.main.push(
                {
                  seq: 12,
                  branchId: 'main',
                  ts: 1700000012000,
                  actor: 'Antigravity',
                  op: { op: 'upsert_group', id: 'g-ship', title: 'Delivery', tone: 'warning' },
                },
                {
                  seq: 13,
                  branchId: 'main',
                  ts: 1700000013000,
                  actor: 'Antigravity',
                  op: {
                    op: 'add_node',
                    id: 'n-ship',
                    title: 'Ship PR #230',
                    summary: 'Attach browser screenshots and open PR',
                    status: 'active',
                    groupId: 'g-ship',
                  },
                },
                {
                  seq: 14,
                  branchId: 'main',
                  ts: 1700000014000,
                  actor: 'Antigravity',
                  op: {
                    op: 'add_edge',
                    from: 'n-verify',
                    to: 'n-ship',
                    kind: 'evolves_to',
                    label: 'release',
                  },
                }
              );
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(states));
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 350 });

            await page.waitFor(
              `(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
                const scale = Number(card?.getAttribute('data-graph-scale') ?? '1');
                return card?.getAttribute('data-graph-total-steps') === '14' && scale > 0.25 && scale < ${initial.scale};
              })()`,
              8_000,
            );

            const afterGrowth = await page.evalJson<{ scale: number; allInside: boolean }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const stage = card?.querySelector('[data-testid="graph-stage"]');
              const stageRect = stage?.getBoundingClientRect();
              const nodes = Array.from(card?.querySelectorAll('[data-testid^="graph-node-n-"]') ?? []);
              return {
                scale: Number(card?.getAttribute('data-graph-scale') ?? '1'),
                allInside: Boolean(stageRect) && nodes.length === 6 && nodes.every((n) => {
                  const r = n.getBoundingClientRect();
                  return r.left >= stageRect.left - 2 && r.right <= stageRect.right + 2;
                }),
              };
            })()`);
            expect(afterGrowth.scale).toBeLessThan(initial.scale);
            expect(afterGrowth.allInside).toBe(true);

            // 3. Test Zoom controls (100%, +, Fit)
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-zoom-100-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
                return card?.getAttribute('data-graph-auto-fit') === 'false' && Number(card?.getAttribute('data-graph-scale')) === 1;
              })()`,
              5_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-fit-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-auto-fit') === 'true'`,
              5_000,
            );

            // 4. Test drag-pan inside graph stage does NOT pan the main canvas
            const panSetup = await page.evalJson<{
              startX: number;
              startY: number;
              panXBefore: number;
              panYBefore: number;
              canvasTransformBefore: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const stage = card?.querySelector('[data-testid="graph-stage"]');
              const rect = stage.getBoundingClientRect();
              const canvasStage = document.querySelector('.canvas-stage');
              return {
                startX: Math.round(rect.right - 22),
                startY: Math.round(rect.bottom - 22),
                panXBefore: Number(card?.getAttribute('data-graph-pan-x') ?? '0'),
                panYBefore: Number(card?.getAttribute('data-graph-pan-y') ?? '0'),
                canvasTransformBefore: canvasStage ? getComputedStyle(canvasStage).transform : '',
              };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: panSetup.startX,
              y: panSetup.startY,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: panSetup.startX - 55,
              y: panSetup.startY - 30,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: panSetup.startX - 55,
              y: panSetup.startY - 30,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });

            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-auto-fit') === 'false'`,
              5_000,
            );

            const panAfter = await page.evalJson<{
              panXAfter: number;
              panYAfter: number;
              canvasTransformAfter: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const canvasStage = document.querySelector('.canvas-stage');
              return {
                panXAfter: Number(card?.getAttribute('data-graph-pan-x') ?? '0'),
                panYAfter: Number(card?.getAttribute('data-graph-pan-y') ?? '0'),
                canvasTransformAfter: canvasStage ? getComputedStyle(canvasStage).transform : '',
              };
            })()`);

            expect(panAfter.panXAfter).toBeLessThan(panSetup.panXBefore - 30);
            expect(panAfter.panYAfter).toBeLessThan(panSetup.panYBefore - 15);
            expect(panAfter.canvasTransformAfter).toBe(panSetup.canvasTransformBefore);

            // Re-lock Auto-Fit
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-fit-btn"]')?.click();
              return true;
            })()`);

            // 5. Toggle LR -> TB layout direction
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-direction-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-direction') === 'TB'`,
              5_000,
            );
            // Switch back to LR
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-direction-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-direction') === 'LR'`,
              5_000,
            );

            // 6. Expand & collapse replay bar in card mode
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-replay-toggle-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-replay-bar"] [data-testid="graph-replay-speed-btn"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-replay-toggle-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-replay-collapsed"]'))`,
              5_000,
            );

            // 7. Click compact fileRef chip inside node -> copies full path WITHOUT opening detail drawer
            await page.evalJson(`(() => {
              window.__copiedText = null;
              Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                  writeText: async (text) => {
                    window.__copiedText = text;
                  },
                },
              });
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-fileref-n-autofit"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-fileref-n-autofit"]')?.getAttribute('data-copied') === 'true'`,
              5_000,
            );
            const copyCheck = await page.evalJson<{ copiedText: string | null; hasDrawer: boolean }>(
              `(() => ({
                copiedText: window.__copiedText ?? null,
                hasDrawer: Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-detail"]')),
              }))()`,
            );
            expect(copyCheck.copiedText).toBe('src/canvas-runtime/artifactGraph.ts:520');
            expect(copyCheck.hasDrawer).toBe(false);

            // 8. Select middle node `n-autofit` -> verifies upstream/downstream causal highlight & dimmed sibling
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-n-autofit"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-n-autofit"]')?.getAttribute('data-causal-state') === 'focus'`,
              5_000,
            );
            const causalCheck = await page.evalJson<{
              audit: string | null;
              autofit: string | null;
              verify: string | null;
              ship: string | null;
              sibling: string | null;
              chrome: string | null;
            }>(`(() => {
              const root = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
              const get = (id) => root?.querySelector('[data-testid="graph-node-' + id + '"]')?.getAttribute('data-causal-state') ?? null;
              return {
                audit: get('n-audit'),
                autofit: get('n-autofit'),
                verify: get('n-verify'),
                ship: get('n-ship'),
                sibling: get('n-sibling'),
                chrome: get('n-chrome'),
              };
            })()`);
            expect(causalCheck.audit).toBe('upstream');
            expect(causalCheck.autofit).toBe('focus');
            expect(causalCheck.verify).toBe('downstream');
            expect(causalCheck.ship).toBe('downstream');
            expect(causalCheck.sibling).toBe('dimmed');
            expect(causalCheck.chrome).toBe('dimmed');

            // Close detail drawer
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-node-detail-close"]')?.click();
              return true;
            })()`);

            // 9. Double-click blank area of graph stage -> opens Focus modal with full replay bar expanded
            await page.evalJson(`(() => {
              const stage = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-stage"]');
              stage?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"][data-graph-replay-expanded="true"]'))`,
              8_000,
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
