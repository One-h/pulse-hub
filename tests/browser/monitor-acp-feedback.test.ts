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
const PREVIEW_NOTIFICATION_RULES_KEY = 'pulse-hub:preview:notification-rules';
const PREVIEW_ACP_ROUTING_HISTORY_KEY = 'pulse-hub:preview:acp-routing-history';

const MONITOR_WIDGET_ID = 'com.pulsehub.artifact.ci-feedback-monitor';
const TARGET_SESSION_ID = 'acp-ci-release-agent';

async function waitForCondition<T>(
  check: () => Promise<T | null | false | undefined>,
  timeoutMs = 7000,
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
  if (process.env.CAPTURE_ISSUE_293_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

const MONITOR_PACKAGE = {
  manifest: {
    schemaVersion: '1.0',
    id: MONITOR_WIDGET_ID,
    name: 'CI Pipeline Monitor',
    version: '0.1.0',
    author: 'acp:canvas_deliver',
    renderer: 'schema',
    defaultSize: { w: 430, h: 240 },
    topics: [],
    sources: [],
    permissions: { network: [], commands: [] },
    configSchema: {},
    actions: [],
    allowAiRead: true,
    artifact: {
      kind: 'rich',
      sourceSessionId: TARGET_SESSION_ID,
      artifactId: 'ci-feedback-monitor',
      version: 1,
      liveStatus: 'pending_approval',
      liveProposal: {
        summary: 'Watch CI pipeline status every 30s and notify the release agent automatically.',
        permissions: {
          commands: ['gh'],
          network: [],
        },
        sources: [
          {
            id: 'gh-ci-watch',
            type: 'local_command',
            command: 'gh',
            args: ['run', 'list', '--limit', '1', '--json', 'status,conclusion'],
            intervalSec: 30,
            topic: 'ci.pipeline.status',
          },
        ],
        acpFeedback: [
          {
            summary: 'Notify release agent whenever pipeline status updates',
            cooldownSec: 60,
            dedupKeyTemplate: '{{status}}-{{seq}}',
            dedupTtlSec: 120,
            promptTemplate: 'CI monitor update on {{topic}}: {{payload}}',
          },
        ],
      },
    },
  },
  logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
  viewJs: 'export function render() { return false; }',
  viewHtml: null,
};

const MONITOR_STATE = {
  title: 'CI Pipeline Monitor',
  subtitle: 'main · GitHub Actions',
  badge: 'WATCHING',
  badgeTone: 'accent',
  blocks: [
    {
      type: 'row',
      gap: 'sm',
      children: [
        { type: 'kpi', label: 'Build', value: 'Passing', tone: 'success' },
        { type: 'kpi', label: 'Tests', value: '42 / 42', tone: 'accent' },
      ],
    },
    {
      type: 'markdown',
      content: 'Ready to enable live checks and automatic feedback to **CI Release Agent**.',
    },
  ],
};

describe('L3: Monitor Card + ACP Auto-Feedback Unified Approval, Pill & Timeline Attribution (Issue #293)', () => {
  browserIt(
    'renders jargon-free approval feedback section, activates auto-feedback with timeline source badge, toggles pause/resume, and locates target ACP card with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
              sessions: [
                {
                  sessionId: TARGET_SESSION_ID,
                  canvasId: 'default',
                  title: 'CI Release Agent',
                  engine: 'claude',
                  cwd: '/tmp/workspace/pulse-hub',
                  x: 60,
                  y: 100,
                  w: 380,
                  h: 340,
                  visible: true,
                  zIndex: 1,
                  pinned: false,
                  status: 'idle',
                  createdAt: 1000,
                  updatedAt: 1000,
                },
              ],
              packages: [MONITOR_PACKAGE],
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: MONITOR_WIDGET_ID,
                    x: 490,
                    y: 100,
                    w: 440,
                    h: 240,
                    visible: true,
                    zIndex: 2,
                    pinned: false,
                  },
                ],
              },
              states: { [MONITOR_WIDGET_ID]: MONITOR_STATE },
            };

            await page.evalJson<boolean>(
              `(() => {
                const seed = ${JSON.stringify(seedPayload)};
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_NOTIFICATION_RULES_KEY)}, '[]');
                window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_ROUTING_HISTORY_KEY)}, '[]');
                return true;
              })()`,
            );

            await page.navigate(baseUrl, { waitAfterLoadMs: 500 });

            // 1. Pending approval monitor card shows enable button and NO active feedback pill yet
            await waitForCondition(() =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]'))`,
              ),
            );
            const hasPillBeforeApproval = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-feedback-pill"]'))`,
            );
            expect(hasPillBeforeApproval).toBe(false);

            // 2. Open unified approval modal and verify Auto-Feedback section & zero jargon in non-dev mode
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]');
                btn?.click();
                return Boolean(btn);
              })()`,
            );

            const modalCheck = await waitForCondition(() =>
              page.evalJson<{
                open: boolean;
                hasFeedbackSection: boolean;
                toggleChecked: boolean;
                targetText: string;
                cooldownText: string;
                feedbackSectionText: string;
                detailsOpen: boolean;
              } | null>(
                `(() => {
                  const modal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
                  if (!modal) return null;
                  const fb = modal.querySelector('[data-testid="artifact-live-approval-feedback"]');
                  const toggle = modal.querySelector('[data-testid="artifact-live-approval-feedback-toggle"]');
                  const target = modal.querySelector('[data-testid="artifact-live-approval-feedback-target"]');
                  const cooldown = modal.querySelector('[data-testid="artifact-live-approval-feedback-cooldown"]');
                  const details = modal.querySelector('details');
                  return {
                    open: true,
                    hasFeedbackSection: Boolean(fb),
                    toggleChecked: Boolean(toggle && toggle.checked),
                    targetText: target?.textContent?.trim() ?? '',
                    cooldownText: cooldown?.textContent?.trim() ?? '',
                    feedbackSectionText: fb?.textContent ?? '',
                    detailsOpen: Boolean(details && details.open),
                  };
                })()`,
              ),
            );

            expect(modalCheck.hasFeedbackSection).toBe(true);
            expect(modalCheck.toggleChecked).toBe(true);
            expect(modalCheck.targetText).toContain('CI Release Agent');
            expect(modalCheck.cooldownText).toContain('60');
            expect(modalCheck.detailsOpen).toBe(false);

            // Zero internal jargon in visible non-dev-mode feedback section
            for (const jargon of ['routeToAcpSession', 'dedupKeyTemplate', 'ci.pipeline.status']) {
              expect(modalCheck.feedbackSectionText).not.toContain(jargon);
            }

            await sleep(150);
            await captureEvidenceIfEnabled(page, 'issue-293-approval-modal.png');

            // Unchecking shows read-only hint, then re-check before confirming
            await page.evalJson<boolean>(
              `(() => {
                const toggle = document.querySelector('[data-testid="artifact-live-approval-feedback-toggle"]');
                toggle?.click();
                return true;
              })()`,
            );
            const hasReadOnlyHint = await waitForCondition(() =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="artifact-live-approval-feedback-readonly-hint"]'))`,
              ),
            );
            expect(hasReadOnlyHint).toBe(true);

            await page.evalJson<boolean>(
              `(() => {
                const toggle = document.querySelector('[data-testid="artifact-live-approval-feedback-toggle"]');
                toggle?.click();
                const confirm = document.querySelector('[data-testid="artifact-live-approval-confirm"]');
                confirm?.click();
                return true;
              })()`,
            );

            // 3. Verify monitor card activates, feedback pill shows active + target + last time,
            //    and target ACP timeline displays the routed feedback with monitor source label
            const activeCheck = await waitForCondition(() =>
              page.evalJson<{
                liveChipVisible: boolean;
                pillState: string | null;
                pillText: string;
                hasLastTime: boolean;
                acpSourceLabel: string | null;
              } | null>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"]');
                  if (!card) return null;
                  const liveChip = card.querySelector('[data-testid="artifact-live-status-chip"]');
                  const pill = card.querySelector('[data-testid="artifact-feedback-pill"]');
                  const lastTime = card.querySelector('[data-testid="artifact-feedback-last-time"]');
                  const acpCard = document.querySelector('[data-session-id="${TARGET_SESSION_ID}"]');
                  const sourceBadge = acpCard?.querySelector('[data-testid="acp-msg-user-source"]');
                  if (!liveChip || !pill || !sourceBadge || !lastTime) return null;
                  return {
                    liveChipVisible: true,
                    pillState: pill.getAttribute('data-feedback-state'),
                    pillText: pill.textContent?.trim() ?? '',
                    hasLastTime: Boolean(lastTime && lastTime.textContent?.trim()),
                    acpSourceLabel: sourceBadge.textContent?.trim() ?? null,
                  };
                })()`,
              ),
            );

            expect(activeCheck.liveChipVisible).toBe(true);
            expect(activeCheck.pillState).toBe('active');
            expect(activeCheck.pillText).toContain('CI Release Agent');
            expect(activeCheck.hasLastTime).toBe(true);
            expect(activeCheck.acpSourceLabel).toContain('CI Pipeline Monitor');

            await sleep(250);
            await captureEvidenceIfEnabled(page, 'issue-293-active-feedback-and-timeline.png');

            // 4. Quick pause auto-feedback on monitor card: feedback becomes paused while live chip remains active
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-feedback-toggle-btn"]');
                btn?.click();
                return Boolean(btn);
              })()`,
            );

            const pausedState = await waitForCondition(() =>
              page.evalJson<{ pillState: string | null; liveChipStillVisible: boolean } | null>(
                `(() => {
                  const card = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"]');
                  const pill = card?.querySelector('[data-testid="artifact-feedback-pill"]');
                  const liveChip = card?.querySelector('[data-testid="artifact-live-status-chip"]');
                  if (pill?.getAttribute('data-feedback-state') !== 'paused') return null;
                  return {
                    pillState: pill.getAttribute('data-feedback-state'),
                    liveChipStillVisible: Boolean(liveChip),
                  };
                })()`,
              ),
            );
            expect(pausedState.pillState).toBe('paused');
            expect(pausedState.liveChipStillVisible).toBe(true);

            await sleep(180);
            await captureEvidenceIfEnabled(page, 'issue-293-feedback-paused.png');

            // 5. Resume auto-feedback and click target locate button
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-feedback-toggle-btn"]');
                btn?.click();
                return Boolean(btn);
              })()`,
            );

            await waitForCondition(() =>
              page.evalJson<boolean>(
                `document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-feedback-pill"]')?.getAttribute('data-feedback-state') === 'active'`,
              ),
            );

            await page.evalJson<boolean>(
              `(() => {
                const locateBtn = document.querySelector('[data-widget-id="${MONITOR_WIDGET_ID}"] [data-testid="artifact-feedback-locate-btn"]');
                locateBtn?.click();
                return Boolean(locateBtn);
              })()`,
            );

            const targetSelected = await waitForCondition(() =>
              page.evalJson<boolean>(
                `document.querySelector('[data-session-id="${TARGET_SESSION_ID}"]')?.getAttribute('data-selected') === 'true'`,
              ),
            );
            expect(targetSelected).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    30_000,
  );
});
