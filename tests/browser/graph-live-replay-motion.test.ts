import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
} from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const THEME_STORAGE_KEY = 'pulse-hub:theme-id';

async function maybeCaptureScreenshot(
  page: { cdp: { send: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T> } },
  filename: string,
): Promise<void> {
  if (process.env.CAPTURE_ISSUE_289_SCREENSHOTS !== '1') return;
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = await page.cdp.send<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

function buildLiveReplayMotionFixture() {
  const widgetId = 'com.pulsehub.artifact.graph-motion-demo';
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      actor: 'Claude Code',
      note: 'Create triage stage',
      op: { op: 'upsert_group', id: 'g-triage', title: 'Triage', tone: 'warning' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      actor: 'Claude Code',
      note: 'Create investigation stage',
      op: { op: 'upsert_group', id: 'g-analysis', title: 'Analysis', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      actor: 'Claude Code',
      note: 'Observed checkout latency spike',
      op: {
        op: 'add_node',
        id: 'n-alert',
        title: 'Checkout P99 Spike 4.2s',
        summary: 'Elevated latency after v2.18 rollout',
        status: 'blocked',
        groupId: 'g-triage',
        fileRef: 'services/checkout/handler.ts:142',
      },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      actor: 'Claude Code',
      note: 'Inspect Redis lock contention',
      op: {
        op: 'add_node',
        id: 'n-redis',
        title: 'Redis Lock Contention',
        summary: 'Check lock wait on hot SKU keys',
        status: 'exploring',
        groupId: 'g-analysis',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700000005000,
      actor: 'Claude Code',
      note: 'Link alert to Redis hypothesis',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-redis',
        kind: 'leads_to',
        label: 'investigate',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700000006000,
      actor: 'Claude Code',
      note: 'Rule out Redis contention',
      op: {
        op: 'update_node',
        id: 'n-redis',
        status: 'rejected',
        reason: 'Redis INFO lock wait < 1.5ms',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700000007000,
      actor: 'Claude Code',
      note: 'Investigate DB connection pool',
      op: {
        op: 'add_node',
        id: 'n-pool',
        title: 'DB Pool Saturation',
        summary: 'Active connections pinned at 32/32',
        status: 'exploring',
        groupId: 'g-analysis',
        fileRef: 'services/checkout/db.ts:58',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700000008000,
      actor: 'Claude Code',
      note: 'Connect ruled-out hypothesis to DB pool',
      op: {
        op: 'add_edge',
        from: 'n-redis',
        to: 'n-pool',
        kind: 'refutes',
        label: 'pivot',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700000009000,
      actor: 'Claude Code',
      note: 'Confirm DB pool saturation',
      op: {
        op: 'update_node',
        id: 'n-pool',
        status: 'verified',
        evidence: 'pg_stat_activity waiting=48',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700000010000,
      actor: 'Claude Code',
      note: 'Create resolution stage',
      op: { op: 'upsert_group', id: 'g-resolution', title: 'Resolution', tone: 'success' },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1700000011000,
      actor: 'Claude Code',
      note: 'Finalize connection pool increase',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Expand Pool to 64',
        summary: 'Add statement timeout 1500ms & index',
        status: 'decided',
        groupId: 'g-resolution',
      },
    },
    {
      seq: 12,
      branchId: 'main',
      ts: 1700000012000,
      actor: 'Claude Code',
      note: 'Link verified cause to mitigation',
      op: {
        op: 'add_edge',
        from: 'n-pool',
        to: 'n-fix',
        kind: 'supports',
        label: 'mitigate',
      },
    },
    {
      seq: 13,
      branchId: 'main',
      ts: 1700000013000,
      actor: 'Claude Code',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Confirmed & Mitigated',
        summary: 'P99 latency recovered to 180ms',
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
          name: 'Incident Replay Motion',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 640, h: 430 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            artifactId: 'graph-motion-demo',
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
          x: 110,
          y: 96,
          w: 640,
          h: 430,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'Incident Replay Motion',
        subtitle: 'Live & replay motion verification',
        graph: {
          artifactId: 'graph-motion-demo',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: 1700000000000 }],
          opsByBranch: { main: ops },
        },
      },
    },
  };
}

describe('L3: Living Graph Live & Replay Motion E2E (Issue #289)', () => {
  browserIt(
    'animates group/node entrance, smooth layout transition, edge pathLength growth + pulse, status ripple, milestone highlight, and strictly disables motion under windowHidden & prefers-reduced-motion without gesture regressions',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            // Prepare configurable document.hidden hook BEFORE app boots so windowHidden can be toggled cleanly
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: `(() => {
                let mockHidden = false;
                window.__setMockHidden = (val) => { mockHidden = Boolean(val); };
                Object.defineProperty(document, 'hidden', {
                  configurable: true,
                  get: () => mockHidden,
                });
                Object.defineProperty(document, 'visibilityState', {
                  configurable: true,
                  get: () => (mockHidden ? 'hidden' : 'visible'),
                });
              })();`,
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildLiveReplayMotionFixture();

            await page.evalJson(`(() => {
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 350 });

            const cardSel = `[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]`;
            const focusSel = `[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"][data-graph-mode="focus"]`;

            await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(cardSel)}))`, 10_000);

            // 1. Initial static mount: calm 0 FPS (motionEpoch === 0, zero entrance/ripple/edge-grow classes), smooth layout transition defined
            const initialCheck = await page.evalJson<{
              motionEpoch: string | null;
              motionDisabled: string | null;
              milestoneStep: string | null;
              enteringCount: number;
              edgeGrowingCount: number;
              rippleCount: number;
              nodeTransitionProps: string;
              groupTransitionProps: string;
            }>(`(() => {
              const card = document.querySelector(${JSON.stringify(cardSel)});
              const node = card?.querySelector('[data-testid="graph-node-n-alert"]');
              const group = card?.querySelector('[data-testid="graph-group-g-triage"]');
              return {
                motionEpoch: card?.getAttribute('data-graph-motion-epoch') ?? null,
                motionDisabled: card?.getAttribute('data-graph-motion-disabled') ?? null,
                milestoneStep: card?.getAttribute('data-graph-milestone-step') ?? null,
                enteringCount: card?.querySelectorAll('.is-motion-entering').length ?? 0,
                edgeGrowingCount: card?.querySelectorAll('.is-edge-growing').length ?? 0,
                rippleCount: card?.querySelectorAll('.artifact-graph-status-ripple').length ?? 0,
                nodeTransitionProps: node ? getComputedStyle(node).transitionProperty : '',
                groupTransitionProps: group ? getComputedStyle(group).transitionProperty : '',
              };
            })()`);

            expect(initialCheck.motionEpoch).toBe('0');
            expect(initialCheck.motionDisabled).toBe('false');
            expect(initialCheck.milestoneStep).toBe('true');
            expect(initialCheck.enteringCount).toBe(0);
            expect(initialCheck.edgeGrowingCount).toBe(0);
            expect(initialCheck.rippleCount).toBe(0);
            expect(initialCheck.nodeTransitionProps).toContain('transform');
            expect(initialCheck.groupTransitionProps).toContain('transform');
            expect(initialCheck.groupTransitionProps).toContain('width');
            expect(initialCheck.groupTransitionProps).toContain('height');

            // 2. Open Focus modal with full replay bar expanded
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(focusSel)}))`, 10_000);

            const setFocusStep = async (step: number) => {
              await page.evalJson(`(() => {
                const slider = document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-replay-slider"]');
                if (!slider) return false;
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                setter?.call(slider, String(${step}));
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              })()`);
              await page.waitFor(
                `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-step') === '${step}'`,
                5_000,
              );
            };

            const clickFocusNext = async (expectedStep: number) => {
              await page.evalJson(`(() => {
                document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-replay-next-btn"]')?.click();
                return true;
              })()`);
              await page.waitFor(
                `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-step') === '${expectedStep}'`,
                5_000,
              );
            };

            // Step to 6 first, mark the DOM element for n-alert to verify stable DOM identity across layout updates
            await setFocusStep(6);
            await page.evalJson(`(() => {
              const alertEl = document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-node-n-alert"]');
              window.__trackedAlertNode = alertEl;
              return Boolean(alertEl);
            })()`);

            // Step 6 -> Step 7: adds node `n-pool` (pop-in entrance) while preserving `n-alert` DOM node identity for smooth layout transition
            await clickFocusNext(7);
            const step7Check = await page.evalJson<{
              poolMotionKind: string | null;
              poolEntering: boolean;
              poolRippling: boolean;
              alertSameDomRef: boolean;
              alertMotionKind: string | null;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const pool = root?.querySelector('[data-testid="graph-node-n-pool"]');
              const alertEl = root?.querySelector('[data-testid="graph-node-n-alert"]');
              return {
                poolMotionKind: pool?.getAttribute('data-motion-kind') ?? null,
                poolEntering: Boolean(pool?.classList.contains('is-motion-entering')),
                poolRippling: Boolean(pool?.classList.contains('is-status-rippling')),
                alertSameDomRef: alertEl === window.__trackedAlertNode,
                alertMotionKind: alertEl?.getAttribute('data-motion-kind') ?? null,
              };
            })()`);

            expect(step7Check.poolMotionKind).toBe('added');
            expect(step7Check.poolEntering).toBe(true);
            expect(step7Check.poolRippling).toBe(false);
            expect(step7Check.alertSameDomRef).toBe(true);
            expect(step7Check.alertMotionKind).toBe('idle');

            // Step 7 -> Step 8: adds causal edge `n-redis -> n-pool` with SVG pathLength="1", growth class, and one-shot fiber-optic pulse
            await clickFocusNext(8);
            const step8EdgeId = 'edge:n-redis->n-pool:refutes';
            const step8Check = await page.evalJson<{
              edgeMotion: string | null;
              pathLength: string | null;
              hasGrowingClass: boolean;
              hasPulsePath: boolean;
              pulsePathLength: string | null;
              pulseIterationCount: string;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const edgeGroup = root?.querySelector('[data-testid="graph-edge-${step8EdgeId}"]');
              const edgePath = root?.querySelector('[data-testid="graph-edge-path-${step8EdgeId}"]');
              const pulsePath = root?.querySelector('[data-testid="graph-edge-pulse-${step8EdgeId}"]');
              return {
                edgeMotion: edgeGroup?.getAttribute('data-edge-motion') ?? null,
                pathLength: edgePath?.getAttribute('pathLength') ?? null,
                hasGrowingClass: Boolean(edgePath?.classList.contains('is-edge-growing')),
                hasPulsePath: Boolean(pulsePath),
                pulsePathLength: pulsePath?.getAttribute('pathLength') ?? null,
                pulseIterationCount: pulsePath ? getComputedStyle(pulsePath).animationIterationCount : '',
              };
            })()`);

            expect(step8Check.edgeMotion).toBe('growing');
            expect(step8Check.pathLength).toBe('1');
            expect(step8Check.hasGrowingClass).toBe(true);
            expect(step8Check.hasPulsePath).toBe(true);
            expect(step8Check.pulsePathLength).toBe('1');
            expect(step8Check.pulseIterationCount).toBe('1');

            if (process.env.CAPTURE_ISSUE_289_SCREENSHOTS === '1') {
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) {
                  if (anim.animationName === 'artifact-graph-edge-grow') {
                    anim.pause();
                    anim.currentTime = 240;
                  } else if (anim.animationName === 'artifact-graph-edge-pulse-flow') {
                    anim.pause();
                    anim.currentTime = 260;
                  }
                }
                return true;
              })()`);
              await maybeCaptureScreenshot(page, 'issue-289-dark-edge-grow-pulse.png');
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) anim.play();
                return true;
              })()`);
            }

            // Step 8 -> Step 9: existing node `n-pool` status transitions exploring -> verified with semantic ripple halo
            await page.evalJson(`(() => {
              window.__trackedPoolNode = document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-node-n-pool"]');
              return Boolean(window.__trackedPoolNode);
            })()`);
            await clickFocusNext(9);
            const step9Check = await page.evalJson<{
              poolStatus: string | null;
              poolMotionKind: string | null;
              poolSameDomRef: boolean;
              poolRippling: boolean;
              poolEntering: boolean;
              hasRippleEl: boolean;
              rippleStatus: string | null;
              rippleIterationCount: string;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const pool = root?.querySelector('[data-testid="graph-node-n-pool"]');
              const ripple = root?.querySelector('[data-testid="graph-node-ripple-n-pool"]');
              return {
                poolStatus: pool?.getAttribute('data-node-status') ?? null,
                poolMotionKind: pool?.getAttribute('data-motion-kind') ?? null,
                poolSameDomRef: pool === window.__trackedPoolNode,
                poolRippling: Boolean(pool?.classList.contains('is-status-rippling')),
                poolEntering: Boolean(pool?.classList.contains('is-motion-entering')),
                hasRippleEl: Boolean(ripple),
                rippleStatus: ripple?.getAttribute('data-status') ?? null,
                rippleIterationCount: ripple ? getComputedStyle(ripple).animationIterationCount : '',
              };
            })()`);

            expect(step9Check.poolStatus).toBe('verified');
            expect(step9Check.poolMotionKind).toBe('status-changed');
            expect(step9Check.poolSameDomRef).toBe(true);
            expect(step9Check.poolRippling).toBe(true);
            expect(step9Check.poolEntering).toBe(false);
            expect(step9Check.hasRippleEl).toBe(true);
            expect(step9Check.rippleStatus).toBe('verified');
            expect(step9Check.rippleIterationCount).toBe('1');

            if (process.env.CAPTURE_ISSUE_289_SCREENSHOTS === '1') {
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) {
                  if (anim.animationName === 'artifact-graph-status-ripple-expand') {
                    anim.pause();
                    anim.currentTime = 175;
                  }
                }
                return true;
              })()`);
              await maybeCaptureScreenshot(page, 'issue-289-dark-status-ripple.png');
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) anim.play();
                return true;
              })()`);
            }

            // Step 9 -> Step 10: adds new group `g-resolution` with entrance animation
            await clickFocusNext(10);
            const step10Check = await page.evalJson<{
              groupMotionKind: string | null;
              groupEntering: boolean;
            }>(`(() => {
              const grp = document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-group-g-resolution"]');
              return {
                groupMotionKind: grp?.getAttribute('data-motion-kind') ?? null,
                groupEntering: Boolean(grp?.classList.contains('is-motion-entering')),
              };
            })()`);
            expect(step10Check.groupMotionKind).toBe('added');
            expect(step10Check.groupEntering).toBe(true);

            // Step 10 -> 11 -> 12 -> 13 via Play playback at 2x speed, landing on Milestone step 13
            await page.evalJson(`(() => {
              const speedBtn = document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-replay-speed-btn"]');
              speedBtn?.click(); // 1.5x
              speedBtn?.click(); // 2x (450ms per step)
              document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-replay-play-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                return root?.getAttribute('data-graph-step') === '13' && root?.getAttribute('data-graph-playing') === 'false';
              })()`,
              8_000,
            );

            const step13MilestoneCheck = await page.evalJson<{
              milestoneStep: string | null;
              hasBadge: boolean;
              badgeEntering: boolean;
              captionEntering: boolean;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const badge = root?.querySelector('[data-testid="graph-milestone-badge"]');
              const caption = root?.querySelector('[data-testid="graph-replay-caption"]');
              return {
                milestoneStep: root?.getAttribute('data-graph-milestone-step') ?? null,
                hasBadge: Boolean(badge),
                badgeEntering: Boolean(badge?.classList.contains('is-milestone-entering')),
                captionEntering: Boolean(caption?.classList.contains('is-milestone-entering')),
              };
            })()`);
            expect(step13MilestoneCheck.milestoneStep).toBe('true');
            expect(step13MilestoneCheck.hasBadge).toBe(true);
            expect(step13MilestoneCheck.badgeEntering).toBe(true);
            expect(step13MilestoneCheck.captionEntering).toBe(true);

            if (process.env.CAPTURE_ISSUE_289_SCREENSHOTS === '1') {
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) {
                  if (anim.animationName === 'artifact-graph-milestone-glow') {
                    anim.pause();
                    anim.currentTime = 190;
                  }
                }
                return true;
              })()`);
              await maybeCaptureScreenshot(page, 'issue-289-dark-milestone.png');
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) anim.play();
                return true;
              })()`);
            }

            // Wait > 700ms after one-shot milestone animation -> confirm 0 running animations (0 FPS idle!)
            await sleep(750);
            const runningAnimationsAtIdle = await page.evalJson<number>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              if (!root || typeof root.getAnimations !== 'function') return 0;
              return root
                .getAnimations({ subtree: true })
                .filter((a) => a.playState === 'running').length;
            })()`);
            expect(runningAnimationsAtIdle).toBe(0);

            // 3. Strict `windowHidden === true` gating: stepping while hidden disables all transitions & animations
            await page.evalJson(`(() => {
              window.__setMockHidden(true);
              document.dispatchEvent(new Event('visibilitychange'));
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-window-hidden') === 'true'`,
              5_000,
            );

            await setFocusStep(9);
            const hiddenMotionCheck = await page.evalJson<{
              motionDisabled: string | null;
              hasDisabledClass: boolean;
              rippleCount: number;
              enteringCount: number;
              edgeGrowingCount: number;
              nodeTransitionDuration: string;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const pool = root?.querySelector('[data-testid="graph-node-n-pool"]');
              return {
                motionDisabled: root?.getAttribute('data-graph-motion-disabled') ?? null,
                hasDisabledClass: Boolean(root?.classList.contains('is-motion-disabled')),
                rippleCount: root?.querySelectorAll('.artifact-graph-status-ripple').length ?? 0,
                enteringCount: root?.querySelectorAll('.is-motion-entering').length ?? 0,
                edgeGrowingCount: root?.querySelectorAll('.is-edge-growing').length ?? 0,
                nodeTransitionDuration: pool ? getComputedStyle(pool).transitionDuration : '',
              };
            })()`);
            expect(hiddenMotionCheck.motionDisabled).toBe('true');
            expect(hiddenMotionCheck.hasDisabledClass).toBe(true);
            expect(hiddenMotionCheck.rippleCount).toBe(0);
            expect(hiddenMotionCheck.enteringCount).toBe(0);
            expect(hiddenMotionCheck.edgeGrowingCount).toBe(0);
            expect(hiddenMotionCheck.nodeTransitionDuration).toBe('0s');

            // Restore visibility -> stale hidden step must NOT replay animations
            await page.evalJson(`(() => {
              window.__setMockHidden(false);
              document.dispatchEvent(new Event('visibilitychange'));
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-window-hidden') === 'false'`,
              5_000,
            );
            const restoredEpoch = await page.evalJson<string | null>(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-motion-epoch') ?? null`,
            );
            expect(restoredEpoch).toBe('0');

            // 4. Strict `prefers-reduced-motion: reduce` gating via CDP media emulation
            await page.cdp.send('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
            });
            await page.waitFor(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-motion-disabled') === 'true'`,
              5_000,
            );

            await setFocusStep(12);
            const reducedMotionCheck = await page.evalJson<{
              motionDisabled: string | null;
              edgeGrowingCount: number;
              pulseCount: number;
              nodeTransitionDuration: string;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const node = root?.querySelector('[data-testid="graph-node-n-fix"]');
              return {
                motionDisabled: root?.getAttribute('data-graph-motion-disabled') ?? null,
                edgeGrowingCount: root?.querySelectorAll('.is-edge-growing').length ?? 0,
                pulseCount: root?.querySelectorAll('.artifact-graph-edge-pulse').length ?? 0,
                nodeTransitionDuration: node ? getComputedStyle(node).transitionDuration : '',
              };
            })()`);
            expect(reducedMotionCheck.motionDisabled).toBe('true');
            expect(reducedMotionCheck.edgeGrowingCount).toBe(0);
            expect(reducedMotionCheck.pulseCount).toBe(0);
            expect(reducedMotionCheck.nodeTransitionDuration).toBe('0s');

            // Clear reduced-motion emulation
            await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });
            await page.waitFor(
              `document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-motion-disabled') === 'false'`,
              5_000,
            );

            // 5. Verify zero regressions for stage drag-pan (zero lag), wheel pan, Ctrl+wheel zoom & node selection
            const stageBounds = await page.evalJson<{
              x: number;
              y: number;
              panXBefore: number;
              panYBefore: number;
              scaleBefore: number;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const stage = root?.querySelector('[data-testid="graph-stage"]');
              const r = stage.getBoundingClientRect();
              return {
                x: Math.round(r.right - 32),
                y: Math.round(r.bottom - 32),
                panXBefore: Number(root?.getAttribute('data-graph-pan-x') ?? '0'),
                panYBefore: Number(root?.getAttribute('data-graph-pan-y') ?? '0'),
                scaleBefore: Number(root?.getAttribute('data-graph-scale') ?? '1'),
              };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: stageBounds.x,
              y: stageBounds.y,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: stageBounds.x - 48,
              y: stageBounds.y - 26,
              button: 'left',
              buttons: 1,
            });

            const midDragCheck = await page.evalJson<{
              layerTransition: string;
              nodeTransition: string;
              panX: number;
            }>(`(() => {
              const root = document.querySelector(${JSON.stringify(focusSel)});
              const layer = root?.querySelector('[data-testid="graph-viewport-layer"]');
              const node = root?.querySelector('[data-testid="graph-node-n-alert"]');
              return {
                layerTransition: layer ? getComputedStyle(layer).transitionDuration : '',
                nodeTransition: node ? getComputedStyle(node).transitionDuration : '',
                panX: Number(root?.getAttribute('data-graph-pan-x') ?? '0'),
              };
            })()`);
            expect(midDragCheck.layerTransition).toBe('0s');
            expect(midDragCheck.nodeTransition).toBe('0s');
            expect(midDragCheck.panX).toBeLessThan(stageBounds.panXBefore - 30);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: stageBounds.x - 48,
              y: stageBounds.y - 26,
              button: 'left',
              buttons: 0,
              clickCount: 1,
            });

            // Ctrl + wheel zoom works cleanly
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: stageBounds.x - 100,
              y: stageBounds.y - 100,
              modifiers: 2,
              deltaX: 0,
              deltaY: -24,
            });
            await sleep(80);
            const scaleAfterZoom = await page.evalJson<number>(
              `Number(document.querySelector(${JSON.stringify(focusSel)})?.getAttribute('data-graph-scale') ?? '1')`,
            );
            expect(scaleAfterZoom).toBeGreaterThan(stageBounds.scaleBefore);

            // Node click selection opens detail drawer cleanly
            await page.evalJson(`(() => {
              document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-node-n-pool"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelector(${JSON.stringify(focusSel)} + ' [data-testid="graph-node-detail"]')?.getAttribute('data-node-id') === 'n-pool'`,
              5_000,
            );

            // Optional Light Theme visual verification capture (paper theme: status ripple + edge growth + milestone)
            if (process.env.CAPTURE_ISSUE_289_SCREENSHOTS === '1') {
              await page.evalJson(`(() => {
                localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'paper');
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 350 });
              await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(cardSel)}))`, 10_000);
              await maybeCaptureScreenshot(page, 'issue-289-light-card-milestone.png');

              await page.evalJson(`(() => {
                document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-focus-btn"]')?.click();
                return true;
              })()`);
              await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(focusSel)}))`, 10_000);
              await setFocusStep(8);
              await clickFocusNext(9);
              await page.evalJson(`(() => {
                const root = document.querySelector(${JSON.stringify(focusSel)});
                for (const anim of root?.getAnimations({ subtree: true }) ?? []) {
                  if (anim.animationName === 'artifact-graph-status-ripple-expand') {
                    anim.pause();
                    anim.currentTime = 175;
                  }
                }
                return true;
              })()`);
              await maybeCaptureScreenshot(page, 'issue-289-light-status-ripple.png');
            }

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
