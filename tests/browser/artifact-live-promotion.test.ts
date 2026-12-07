import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const PR_WIDGET_ID = 'com.pulsehub.artifact.pr-185-live';
const PUSH_WIDGET_ID = 'com.pulsehub.artifact.batch-progress';

async function waitForCondition<T>(
  check: () => Promise<T | null | false | undefined>,
  timeoutMs = 6000,
  stepMs = 80,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await sleep(stepMs);
  }
  throw new Error(`waitForCondition timed out after ${timeoutMs}ms`);
}

async function captureEvidenceIfEnabled(
  page: HeadlessPageSession,
  filename: string,
): Promise<void> {
  if (process.env.CAPTURE_ISSUE_185_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

const DELIVERED_LIVE_PACKAGES = [
  {
    manifest: {
      schemaVersion: '1.0',
      id: PR_WIDGET_ID,
      name: 'PR #185 Live Promotion',
      version: '0.1.0',
      author: 'acp:canvas_deliver',
      renderer: 'schema',
      defaultSize: { w: 430, h: 250 },
      topics: [],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'pr',
        sourceSessionId: 'acp-dev-worker',
        artifactId: 'pr-185-live',
        version: 1,
        sourceUrl: 'https://github.com/One-h/pulse-hub/pull/185',
        liveStatus: 'pending_approval',
        liveProposal: {
          summary: 'Monitor CI checks and review status automatically on this PR card.',
          permissions: {
            commands: ['gh'],
            network: [],
          },
          sources: [
            {
              id: 'gh-pr-watch',
              type: 'local_command',
              command: 'gh',
              args: ['pr', 'view', '185', '--json', 'statusCheckRollup,reviewDecision'],
              intervalSec: 60,
              topic: 'artifact.pr185.live',
            },
          ],
          actions: [
            {
              id: 'notify-ready',
              label: 'Mark Ready',
              kind: 'bus_publish',
              topic: 'artifact.pr185.ack',
              requiresConfirm: true,
            },
          ],
        },
      },
    },
    logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
    viewJs: 'export function render() { return false; }',
    viewHtml: null,
  },
  {
    manifest: {
      schemaVersion: '1.0',
      id: PUSH_WIDGET_ID,
      name: 'Batch Migration Progress',
      version: '0.1.0',
      author: 'acp:canvas_deliver',
      renderer: 'schema',
      defaultSize: { w: 380, h: 210 },
      topics: [],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'rich',
        sourceSessionId: 'acp-dev-worker',
        artifactId: 'batch-progress',
        version: 1,
        liveStatus: 'pending_approval',
        liveProposal: {
          summary: 'Subscribe to local progress events with zero command or network permissions.',
          permissions: { commands: [], network: [] },
          sources: [
            {
              id: 'migration-push',
              type: 'push',
              topic: 'jobs.migration.progress',
            },
          ],
        },
      },
    },
    logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
    viewJs: 'export function render() { return false; }',
    viewHtml: null,
  },
];

const DELIVERED_LIVE_STATES = {
  [PR_WIDGET_ID]: {
    title: 'PR #185 Live Promotion',
    subtitle: '#185 · feat/issue-185 → main',
    badge: 'OPEN',
    badgeTone: 'accent',
    blocks: [
      {
        type: 'row',
        gap: 'sm',
        children: [
          { type: 'kpi', label: 'Files', value: 18, tone: 'accent' },
          { type: 'kpi', label: 'Diff', value: '+960 / -62', tone: 'success' },
          { type: 'kpi', label: 'CI', value: 'pending', tone: 'warning' },
        ],
      },
      {
        type: 'markdown',
        content: 'Static PR snapshot ready to enable live CI tracking.',
      },
    ],
    pr: {
      number: 185,
      title: 'PR #185 Live Promotion',
      url: 'https://github.com/One-h/pulse-hub/pull/185',
      status: 'open',
      ci: 'pending',
    },
  },
  [PUSH_WIDGET_ID]: {
    title: 'Batch Migration Progress',
    subtitle: 'Local push stream',
    badge: 'READY',
    badgeTone: 'muted',
    blocks: [
      {
        type: 'markdown',
        content: 'Waiting to enable local push updates.',
      },
    ],
  },
};

describe('L3: Artifact Live Approval, Refresh, Pause, Promote & 0-FPS Idle (Issue #185)', () => {
  browserIt(
    'walks through pending_approval -> approval modal -> active live refresh -> pause -> promote to permanent widget with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
              sessions: [
                {
                  sessionId: 'acp-dev-worker',
                  canvasId: 'default',
                  title: 'PR Delivery Agent',
                  engine: 'claude',
                  cwd: '/tmp/workspace/pulse-hub',
                  x: 60,
                  y: 100,
                  w: 300,
                  h: 220,
                  visible: true,
                  zIndex: 1,
                  pinned: false,
                  status: 'done',
                  createdAt: 1000,
                  updatedAt: 1000,
                },
              ],
              packages: DELIVERED_LIVE_PACKAGES,
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: PR_WIDGET_ID,
                    x: 410,
                    y: 100,
                    w: 440,
                    h: 230,
                    visible: true,
                    zIndex: 2,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: PUSH_WIDGET_ID,
                    x: 410,
                    y: 460,
                    w: 440,
                    h: 180,
                    visible: true,
                    zIndex: 3,
                    pinned: false,
                  },
                ],
              },
              states: DELIVERED_LIVE_STATES,
            };

            await page.evalJson<boolean>(
              `(() => {
                const seed = ${JSON.stringify(seedPayload)};
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
                return true;
              })()`,
            );

            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });

            // 1. Wait for both pending_approval artifact cards to mount cleanly
            const initial = await waitForCondition(async () =>
              page.evalJson<{
                prStatus: string | null;
                prHasEnable: boolean;
                prHasActionsBar: boolean;
                pushStatus: string | null;
                pushHasEnable: boolean;
              } | null>(
                `(() => {
                  const pr = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]');
                  const push = document.querySelector('[data-widget-id="${PUSH_WIDGET_ID}"]');
                  if (!pr || !push) return null;
                  return {
                    prStatus: pr.getAttribute('data-artifact-live-status'),
                    prHasEnable: Boolean(pr.querySelector('[data-testid="artifact-live-enable-btn"]')),
                    prHasActionsBar: Boolean(pr.querySelector('.widget-actions-bar')),
                    pushStatus: push.getAttribute('data-artifact-live-status'),
                    pushHasEnable: Boolean(push.querySelector('[data-testid="artifact-live-enable-btn"]')),
                  };
                })()`,
              ),
            );
            expect(initial.prStatus).toBe('pending_approval');
            expect(initial.prHasEnable).toBe(true);
            expect(initial.prHasActionsBar).toBe(false);
            expect(initial.pushStatus).toBe('pending_approval');
            expect(initial.pushHasEnable).toBe(true);

            await captureEvidenceIfEnabled(page, 'issue-185-1-pending-approval.png');

            // 2. Open approval modal for push-only card first -> verify zero-permission badge, then activate
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${PUSH_WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );

            const pushModal = await waitForCondition(async () =>
              page.evalJson<{ zeroPerm: string | null; sourceKind: string | null } | null>(
                `(() => {
                  const modal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
                  if (!modal) return null;
                  const perms = modal.querySelector('[data-testid="artifact-live-approval-permissions"]');
                  const src = modal.querySelector('[data-testid="artifact-live-approval-sources"] [data-source-kind]');
                  return {
                    zeroPerm: perms?.getAttribute('data-zero-permission') ?? null,
                    sourceKind: src?.getAttribute('data-source-kind') ?? null,
                  };
                })()`,
              ),
            );
            expect(pushModal.zeroPerm).toBe('true');
            expect(pushModal.sourceKind).toBe('push');

            // Approve push card -> becomes active without pull refresh button
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="artifact-live-approval-confirm"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${PUSH_WIDGET_ID}"]');
                  return card?.getAttribute('data-artifact-live-status') === 'active';
                })()`,
              ),
            );
            const pushHasRefreshBtn = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-widget-id="${PUSH_WIDGET_ID}"] [data-testid="artifact-live-refresh-btn"]'))`,
            );
            expect(pushHasRefreshBtn).toBe(false);

            // 3. Open approval modal for PR local_command card -> verify sources, actions, permissions
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );

            const prModal = await waitForCondition(async () =>
              page.evalJson<{
                zeroPerm: string | null;
                sourceKind: string | null;
                hasActions: boolean;
                hasSummary: boolean;
              } | null>(
                `(() => {
                  const modal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
                  if (!modal) return null;
                  return {
                    zeroPerm: modal.querySelector('[data-testid="artifact-live-approval-permissions"]')?.getAttribute('data-zero-permission') ?? null,
                    sourceKind: modal.querySelector('[data-testid="artifact-live-approval-sources"] [data-source-kind]')?.getAttribute('data-source-kind') ?? null,
                    hasActions: Boolean(modal.querySelector('[data-testid="artifact-live-approval-actions"]')),
                    hasSummary: Boolean(modal.querySelector('[data-testid="artifact-live-approval-summary"]')),
                  };
                })()`,
              ),
            );
            expect(prModal.zeroPerm).toBe('false');
            expect(prModal.sourceKind).toBe('command');
            expect(prModal.hasActions).toBe(true);
            expect(prModal.hasSummary).toBe(true);

            await captureEvidenceIfEnabled(page, 'issue-185-2-approval-modal.png');

            // 4. Confirm activation -> card enters active state, live data updates, controlled action bar appears
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="artifact-live-approval-confirm"]')?.click();
                return true;
              })()`,
            );

            const activatedState = await waitForCondition(async () =>
              page.evalJson<{
                liveStatus: string | null;
                hasChip: boolean;
                hasRefresh: boolean;
                hasPause: boolean;
                hasPromote: boolean;
                hasActionBtn: boolean;
                text: string;
              } | null>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]');
                  if (!card || card.getAttribute('data-artifact-live-status') !== 'active') return null;
                  const text = card.textContent ?? '';
                  if (!text.includes('APPROVED')) return null;
                  return {
                    liveStatus: card.getAttribute('data-artifact-live-status'),
                    hasChip: Boolean(card.querySelector('[data-testid="artifact-live-status-chip"]')),
                    hasRefresh: Boolean(card.querySelector('[data-testid="artifact-live-refresh-btn"]')),
                    hasPause: Boolean(card.querySelector('[data-testid="artifact-live-pause-btn"]')),
                    hasPromote: Boolean(card.querySelector('[data-testid="artifact-live-promote-btn"]')),
                    hasActionBtn: Boolean(card.querySelector('[data-testid="widget-action-${PR_WIDGET_ID}-notify-ready"]')),
                    text,
                  };
                })()`,
              ),
            );
            expect(activatedState.liveStatus).toBe('active');
            expect(activatedState.hasChip).toBe(true);
            expect(activatedState.hasRefresh).toBe(true);
            expect(activatedState.hasPause).toBe(true);
            expect(activatedState.hasPromote).toBe(true);
            expect(activatedState.hasActionBtn).toBe(true);

            // Wait for finite 650ms pulse to settle back to 0-FPS idle (data-pulsing="false")
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-status-chip"]')?.getAttribute('data-pulsing') === 'false'`,
              ),
            );

            await captureEvidenceIfEnabled(page, 'issue-185-3-active-live.png');

            // 5. Trigger manual immediate refresh -> updates synced sequence to #2
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-refresh-btn"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]')?.textContent?.includes('#2'))`,
              ),
            );

            // 6. Pause live refresh -> returns to static with resume button intact, then re-activate
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-pause-btn"]')?.click();
                return true;
              })()`,
            );
            const paused = await waitForCondition(async () =>
              page.evalJson<{
                status: string | null;
                hasEnable: boolean;
                hasActionBar: boolean;
              } | null>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]');
                  if (!card || card.getAttribute('data-artifact-live-status') !== 'static') return null;
                  return {
                    status: card.getAttribute('data-artifact-live-status'),
                    hasEnable: Boolean(card.querySelector('[data-testid="artifact-live-enable-btn"]')),
                    hasActionBar: Boolean(card.querySelector('.widget-actions-bar')),
                  };
                })()`,
              ),
            );
            expect(paused.status).toBe('static');
            expect(paused.hasEnable).toBe(true);
            expect(paused.hasActionBar).toBe(false);

            // Re-enable via approval modal
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="artifact-live-approval-confirm"]'))`,
              ),
            );
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="artifact-live-approval-confirm"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]');
                  if (!card || card.getAttribute('data-artifact-live-status') !== 'active') return false;
                  const promoteBtn = card.querySelector('[data-testid="artifact-live-promote-btn"]');
                  return Boolean(promoteBtn && !promoteBtn.disabled);
                })()`,
              ),
            );

            // 7. Promote to permanent widget -> clears artifact marker & source bar, preserves actions, supports pin toggle
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-testid="artifact-live-promote-btn"]')?.click();
                return true;
              })()`,
            );
            const promoted = await waitForCondition(async () =>
              page.evalJson<{
                isArtifact: string | null;
                hasSourceBar: boolean;
                hasActionBtn: boolean;
              } | null>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]');
                  if (!card || card.getAttribute('data-artifact-card') === 'true') return null;
                  return {
                    isArtifact: card.getAttribute('data-artifact-card'),
                    hasSourceBar: Boolean(card.querySelector('[data-testid="artifact-source-bar"]')),
                    hasActionBtn: Boolean(card.querySelector('[data-testid="widget-action-${PR_WIDGET_ID}-notify-ready"]')),
                  };
                })()`,
              ),
            );
            expect(promoted.isArtifact).toBeNull();
            expect(promoted.hasSourceBar).toBe(false);
            expect(promoted.hasActionBtn).toBe(true);

            // Pin the promoted permanent widget -> verify data-pinned="true"
            await page.evalJson<boolean>(
              `(() => {
                const pinBtn = document.querySelector('[data-widget-id="${PR_WIDGET_ID}"] [data-pin-btn="${PR_WIDGET_ID}"]');
                if (!pinBtn) return false;
                pinBtn.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelector('[data-widget-id="${PR_WIDGET_ID}"]')?.getAttribute('data-pinned') === 'true'`,
              ),
            );

            await captureEvidenceIfEnabled(page, 'issue-185-4-promoted-permanent.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 860 } },
        );
      });
    },
    60_000,
  );
});
