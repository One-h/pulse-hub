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

const WIDGET_ID = 'com.pulsehub.artifact.ops-query-resolver';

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
  if (process.env.CAPTURE_ISSUE_299_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

const RESOLVER_PACKAGE = {
  manifest: {
    schemaVersion: '1.0',
    id: WIDGET_ID,
    name: 'Service Metrics Query',
    version: '0.1.0',
    author: 'acp:canvas_deliver',
    renderer: 'schema',
    defaultSize: { w: 440, h: 240 },
    topics: [],
    sources: [],
    resolvers: [],
    permissions: { network: [], commands: [] },
    configSchema: {},
    actions: [],
    allowAiRead: true,
    artifact: {
      kind: 'rich',
      sourceSessionId: 'acp-ops-agent',
      artifactId: 'ops-query-resolver',
      version: 1,
      liveStatus: 'pending_approval',
      liveProposal: {
        summary: 'Exchange temporary session credentials and query service metrics every 30s.',
        permissions: {
          network: ['auth.internal.local', 'metrics.internal.local'],
          commands: [],
        },
        resolvers: [
          {
            id: 'portal_session',
            label: 'Portal Session',
            steps: [
              {
                id: 'init',
                type: 'http',
                url: 'https://auth.internal.local/session/init',
                method: 'GET',
                extract: [
                  { name: 'csrf', from: 'header', path: 'x-csrf-token', sensitive: true },
                  { name: 'cookie', from: 'cookie', sensitive: true },
                ],
              },
              {
                id: 'exchange',
                type: 'http',
                url: 'https://auth.internal.local/session/token',
                method: 'POST',
                contentType: 'form',
                headers: {
                  'X-CSRF-Token': '{{step.init.csrf}}',
                  Cookie: '{{step.init.cookie}}',
                },
                body: { grant: 'session' },
                extract: [
                  { name: 'accessToken', from: 'json', path: 'access_token', sensitive: true },
                ],
              },
            ],
            cacheTtlSec: 300,
          },
        ],
        sources: [
          {
            id: 'metrics-post',
            type: 'http_poll',
            url: 'https://metrics.internal.local/v1/query',
            method: 'POST',
            contentType: 'json',
            headers: {
              Authorization: 'Bearer {{resolver:portal_session.accessToken}}',
            },
            body: { window: '15m', groupBy: 'service' },
            invalidateOn: [
              {
                resolverId: 'portal_session',
                statuses: [401],
                jsonEquals: [{ path: 'code', value: 401 }],
              },
            ],
            intervalSec: 30,
            topic: 'ops.service.metrics',
          },
        ],
      },
    },
  },
  logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
  viewJs: 'export function render() { return false; }',
  viewHtml: null,
};

const RESOLVER_STATE = {
  title: 'Service Metrics Query',
  subtitle: 'Awaiting live approval',
  badge: 'READY',
  badgeTone: 'accent',
  blocks: [
    {
      type: 'row',
      gap: 'sm',
      children: [
        { type: 'kpi', label: 'Window', value: '15m', tone: 'accent' },
        { type: 'kpi', label: 'Error Rate', value: '0.12%', tone: 'success' },
        { type: 'kpi', label: 'P95 Latency', value: '48ms', tone: 'success' },
      ],
    },
    {
      type: 'markdown',
      content: 'Approve live refresh to run the pre-fetch session steps and POST query automatically.',
    },
  ],
};

describe('L3: Approval Modal for Non-GET http_poll and Resolvers (Issue #299)', () => {
  browserIt(
    'displays non-GET method badge and resolver steps cleanly in default mode and activates with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
              sessions: [
                {
                  sessionId: 'acp-ops-agent',
                  canvasId: 'default',
                  title: 'Ops Monitoring Agent',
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
              packages: [RESOLVER_PACKAGE],
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: WIDGET_ID,
                    x: 410,
                    y: 100,
                    w: 440,
                    h: 230,
                    visible: true,
                    zIndex: 2,
                    pinned: false,
                  },
                ],
              },
              states: { [WIDGET_ID]: RESOLVER_STATE },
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

            // Wait for card enable button and click it to open ArtifactLiveApprovalModal
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-widget-id="${WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]'))`,
              ),
            );

            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="${WIDGET_ID}"] [data-testid="artifact-live-enable-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );

            const modalInfo = await waitForCondition(async () =>
              page.evalJson<{
                hasResolversSection: boolean;
                resolverStepCount: number;
                resolverMethods: string[];
                hasSensitiveNote: boolean;
                sourceHttpMethod: string | null;
                sourcesText: string;
                resolversText: string;
                visibleBeforeDetails: string;
                detailsClosed: boolean;
              } | null>(
                `(() => {
                  const modal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
                  if (!modal) return null;
                  const resolversSec = modal.querySelector('[data-testid="artifact-live-approval-resolvers"]');
                  const sourcesSec = modal.querySelector('[data-testid="artifact-live-approval-sources"]');
                  const details = modal.querySelector('details');
                  const methodBadge = modal.querySelector('[data-testid="artifact-live-approval-http-method"]');
                  const resolverMethodBadges = Array.from(modal.querySelectorAll('[data-testid="artifact-live-approval-resolver-method"]'));
                  const clone = modal.cloneNode(true);
                  clone.querySelectorAll('details').forEach((d) => d.remove());
                  return {
                    hasResolversSection: Boolean(resolversSec),
                    resolverStepCount: modal.querySelectorAll('[data-resolver-step-kind]').length,
                    resolverMethods: resolverMethodBadges.map((el) => el.getAttribute('data-http-method') ?? ''),
                    hasSensitiveNote: Boolean(modal.querySelector('[data-testid="artifact-live-approval-resolver-sensitive-note"]')),
                    sourceHttpMethod: methodBadge?.getAttribute('data-http-method') ?? null,
                    sourcesText: sourcesSec?.textContent ?? '',
                    resolversText: resolversSec?.textContent ?? '',
                    visibleBeforeDetails: clone.textContent ?? '',
                    detailsClosed: Boolean(details && !details.hasAttribute('open')),
                  };
                })()`,
              ),
            );

            expect(modalInfo.hasResolversSection).toBe(true);
            expect(modalInfo.resolverStepCount).toBe(2);
            expect(modalInfo.resolverMethods).toEqual(['GET', 'POST']);
            expect(modalInfo.hasSensitiveNote).toBe(true);
            expect(modalInfo.sourceHttpMethod).toBe('POST');
            expect(modalInfo.sourcesText).toContain('metrics.internal.local');
            expect(modalInfo.sourcesText).toContain('POST');
            expect(modalInfo.resolversText).toContain('auth.internal.local');
            expect(modalInfo.detailsClosed).toBe(true);
            // Default non-developer view must not expose internal protocol jargon
            expect(modalInfo.visibleBeforeDetails).not.toContain('http_poll');
            expect(modalInfo.visibleBeforeDetails).not.toContain('contentType');
            expect(modalInfo.visibleBeforeDetails).not.toContain('invalidateOn');
            expect(modalInfo.visibleBeforeDetails).not.toContain('{{resolver:');

            await captureEvidenceIfEnabled(page, 'issue-299-approval-modal.png');

            // Confirm activation and ensure card becomes active with zero console errors
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="artifact-live-approval-confirm"]')?.click();
                return true;
              })()`,
            );

            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelector('[data-widget-id="${WIDGET_ID}"]')?.getAttribute('data-artifact-live-status') === 'active'`,
              ),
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
