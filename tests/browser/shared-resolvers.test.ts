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
const PREVIEW_SHARED_RESOLVERS_KEY = 'pulse-hub:preview:shared-resolvers';

const PENDING_ARTIFACT_ID = 'com.pulsehub.artifact.shared-metrics-card';
const EXISTING_CARD_ID = 'com.pulsehub.existing-ops-card';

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
  if (process.env.CAPTURE_ISSUE_300_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

const SEED_SHARED_RESOLVERS = [
  {
    spec: {
      id: 'ops_sso',
      name: 'Internal Ops Sign-In',
      description: 'Shared session token for internal ops & metrics APIs',
      steps: [
        {
          id: 'login',
          type: 'http',
          url: 'https://auth.internal.local/sso/token',
          method: 'POST',
          contentType: 'json',
          body: { grant: 'client_credentials' },
          extract: [
            { name: 'accessToken', from: 'json', path: 'access_token', sensitive: true },
            { name: 'tenant', from: 'json', path: 'tenant', sensitive: false },
          ],
        },
      ],
      cacheTtlSec: 300,
      allowedTargetHosts: ['api.internal.local', 'metrics.internal.local'],
      permissions: { network: ['auth.internal.local'], commands: [], resolvers: [] },
    },
    status: {
      cached: true,
      consecutiveFailures: 0,
      circuitOpen: false,
      lastError: null,
      cachedExpiresInSec: 260,
    },
  },
  {
    spec: {
      id: 'billing_auth',
      name: 'Billing Portal Auth',
      description: 'Shared billing console session',
      steps: [
        {
          id: 'exchange',
          type: 'http',
          url: 'https://billing-auth.internal.local/token',
          method: 'POST',
          extract: [{ name: 'sessionKey', from: 'json', path: 'token', sensitive: true }],
        },
      ],
      cacheTtlSec: 180,
      allowedTargetHosts: ['billing.internal.local'],
      permissions: { network: ['billing-auth.internal.local'], commands: [], resolvers: [] },
    },
    status: {
      cached: false,
      consecutiveFailures: 2,
      circuitOpen: true,
      lastError: 'step returned HTTP 401',
      cachedExpiresInSec: null,
    },
  },
];

const EXISTING_CARD_PACKAGE = {
  manifest: {
    schemaVersion: '1.0',
    id: EXISTING_CARD_ID,
    name: 'Cluster Overview',
    version: '0.1.0',
    author: 'workspace',
    renderer: 'schema',
    defaultSize: { w: 360, h: 200 },
    topics: ['ops.cluster'],
    sources: [],
    resolvers: [],
    permissions: {
      network: ['api.internal.local'],
      commands: [],
      resolvers: ['ops_sso'],
    },
    configSchema: {},
    actions: [],
    allowAiRead: true,
  },
  logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
  viewJs: 'export function render() { return false; }',
  viewHtml: null,
};

const PENDING_ARTIFACT_PACKAGE = {
  manifest: {
    schemaVersion: '1.0',
    id: PENDING_ARTIFACT_ID,
    name: 'Shared Metrics Monitor',
    version: '0.1.0',
    author: 'acp:canvas_deliver',
    renderer: 'schema',
    defaultSize: { w: 440, h: 240 },
    topics: [],
    sources: [],
    resolvers: [],
    permissions: { network: [], commands: [], resolvers: [] },
    configSchema: {},
    actions: [],
    allowAiRead: true,
    artifact: {
      kind: 'rich',
      sourceSessionId: 'acp-ops-agent',
      artifactId: 'shared-metrics-card',
      version: 1,
      liveStatus: 'pending_approval',
      liveProposal: {
        summary: 'Reuse workspace sign-in to poll live service metrics every 30s.',
        permissions: {
          network: ['metrics.internal.local'],
          commands: [],
          resolvers: ['ops_sso'],
        },
        sources: [
          {
            id: 'metrics-post',
            type: 'http_poll',
            url: 'https://metrics.internal.local/v1/query',
            method: 'POST',
            contentType: 'json',
            headers: {
              Authorization: 'Bearer {{shared:ops_sso.accessToken}}',
            },
            body: { window: '15m' },
            invalidateOn: [{ resolverId: 'shared:ops_sso', statuses: [401] }],
            intervalSec: 30,
            topic: 'ops.shared.metrics',
          },
        ],
      },
    },
  },
  logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
  viewJs: 'export function render() { return false; }',
  viewHtml: null,
};

const FORBIDDEN_DEFAULT_JARGON = [
  'shared_resolvers',
  'single-flight',
  'allowedTargetHosts',
  'sensitive: true',
  'permissions.resolvers',
  'circuit_open',
  'cacheTtlSec',
  '{{shared:',
  'http_poll',
];

describe('L3: Workspace Shared Resolvers Settings UI & Approval Modal (Issue #300)', () => {
  browserIt(
    'manages shared resolvers in Settings, displays reuse details in Approval Modal, and keeps default mode jargon-free with 0 console errors',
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
              packages: [EXISTING_CARD_PACKAGE, PENDING_ARTIFACT_PACKAGE],
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: EXISTING_CARD_ID,
                    x: 60,
                    y: 350,
                    w: 360,
                    h: 190,
                    visible: true,
                    zIndex: 1,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: PENDING_ARTIFACT_ID,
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
              states: {
                [EXISTING_CARD_ID]: {
                  title: 'Cluster Overview',
                  badge: 'OK',
                  badgeTone: 'success',
                  blocks: [{ type: 'kpi', label: 'Nodes', value: '12 / 12', tone: 'success' }],
                },
                [PENDING_ARTIFACT_ID]: {
                  title: 'Shared Metrics Monitor',
                  subtitle: 'Awaiting live approval',
                  badge: 'READY',
                  badgeTone: 'accent',
                  blocks: [
                    {
                      type: 'row',
                      gap: 'sm',
                      children: [
                        { type: 'kpi', label: 'Error Rate', value: '0.08%', tone: 'success' },
                        { type: 'kpi', label: 'P95 Latency', value: '42ms', tone: 'success' },
                      ],
                    },
                  ],
                },
              },
              sharedResolvers: SEED_SHARED_RESOLVERS,
            };

            await page.evalJson<boolean>(
              `(() => {
                const seed = ${JSON.stringify(seedPayload)};
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.packages));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layouts));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
                window.localStorage.setItem(${JSON.stringify(PREVIEW_SHARED_RESOLVERS_KEY)}, JSON.stringify(seed.sharedResolvers));
                return true;
              })()`,
            );

            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            // 1. Open Settings -> Plugins & Secrets (`extensions`)
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="dock-open-settings-btn"], button[aria-label*="Settings"], button[title*="Settings"], button[title*="设置"]'))`,
              ),
            );
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-testid="dock-open-settings-btn"], button[aria-label*="Settings"], button[title*="Settings"], button[title*="设置"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );

            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="settings-tab-extensions"]'))`,
              ),
            );
            await page.evalJson<boolean>(
              `(() => {
                const tab = document.querySelector('[data-testid="settings-tab-extensions"]');
                if (!tab) return false;
                tab.click();
                return true;
              })()`,
            );

            const settingsInfo = await waitForCondition(async () =>
              page.evalJson<{
                itemCount: number;
                opsStatus: string | null;
                billingStatus: string | null;
                opsHostsText: string;
                opsReuseText: string;
                visibleText: string;
              } | null>(
                `(() => {
                  const sec = document.querySelector('[data-testid="shared-resolvers-section"]');
                  if (!sec) return null;
                  const items = sec.querySelectorAll('[data-testid="shared-resolver-item"]');
                  if (items.length < 2) return null;
                  const ops = sec.querySelector('[data-shared-resolver-id="ops_sso"]');
                  const billing = sec.querySelector('[data-shared-resolver-id="billing_auth"]');
                  const clone = sec.cloneNode(true);
                  clone.querySelectorAll('details').forEach((d) => d.remove());
                  return {
                    itemCount: items.length,
                    opsStatus: ops?.getAttribute('data-resolver-status') ?? null,
                    billingStatus: billing?.getAttribute('data-resolver-status') ?? null,
                    opsHostsText: ops?.querySelector('[data-testid="shared-resolver-hosts"]')?.textContent ?? '',
                    opsReuseText: ops?.querySelector('[data-testid="shared-resolver-reuse"]')?.textContent ?? '',
                    visibleText: clone.textContent ?? '',
                  };
                })()`,
              ),
            );

            expect(settingsInfo.itemCount).toBe(2);
            expect(settingsInfo.opsStatus).toBe('cached');
            expect(settingsInfo.billingStatus).toBe('paused');
            expect(settingsInfo.opsHostsText).toContain('api.internal.local');
            expect(settingsInfo.opsHostsText).toContain('metrics.internal.local');
            expect(settingsInfo.opsReuseText).toContain('2');
            for (const jargon of FORBIDDEN_DEFAULT_JARGON) {
              expect(settingsInfo.visibleText).not.toContain(jargon);
            }

            // Test running manual check on `ops_sso` -> masked preview, zero plaintext
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-shared-resolver-id="ops_sso"] [data-testid="shared-resolver-test-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );
            const testResultInfo = await waitForCondition(async () =>
              page.evalJson<{ ok: string | null; text: string } | null>(
                `(() => {
                  const box = document.querySelector('[data-shared-resolver-id="ops_sso"] [data-testid="shared-resolver-test-result"]');
                  if (!box) return null;
                  return { ok: box.getAttribute('data-test-ok'), text: box.textContent ?? '' };
                })()`,
              ),
            );
            expect(testResultInfo.ok).toBe('true');
            expect(testResultInfo.text).toContain('accessToken');
            expect(testResultInfo.text).toContain('••••••••');

            await captureEvidenceIfEnabled(page, 'issue-300-settings-shared-resolvers.png');

            // Reset paused `billing_auth` -> status transitions from paused to ready
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-shared-resolver-id="billing_auth"] [data-testid="shared-resolver-reset-btn"]');
                if (!btn) return false;
                btn.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelector('[data-shared-resolver-id="billing_auth"]')?.getAttribute('data-resolver-status') === 'ready'`,
              ),
            );

            // Create a new shared resolver via the form
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="shared-resolvers-new-btn"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="shared-resolver-form"]'))`,
              ),
            );
            await page.evalJson<boolean>(
              `(() => {
                const setVal = (sel, val) => {
                  const el = document.querySelector(sel);
                  if (!el) return;
                  const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
                  proto?.set?.call(el, val);
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                };
                setVal('[data-testid="sr-input-name"]', 'Telemetry Gateway Auth');
                setVal('[data-testid="sr-input-url"]', 'https://telemetry-auth.internal.local/token');
                setVal('[data-testid="sr-input-allowed-hosts"]', 'telemetry.internal.local');
                return true;
              })()`,
            );
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="shared-resolver-save-btn"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelectorAll('[data-testid="shared-resolver-item"]').length === 3`,
              ),
            );

            // Close Settings modal
            await page.evalJson<boolean>(
              `(() => {
                const close = document.querySelector('[data-testid="settings-close-btn"]');
                close?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(`!document.querySelector('[data-testid="shared-resolvers-section"]')`),
            );

            // 2. Open ArtifactLiveApprovalModal on the card reusing `ops_sso`
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-widget-id="${PENDING_ARTIFACT_ID}"] [data-testid="artifact-live-enable-btn"]'))`,
              ),
            );
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-widget-id="${PENDING_ARTIFACT_ID}"] [data-testid="artifact-live-enable-btn"]')?.click();
                return true;
              })()`,
            );

            const approvalInfo = await waitForCondition(async () =>
              page.evalJson<{
                hasSharedSection: boolean;
                sharedText: string;
                hasSensitiveNote: boolean;
                visibleBeforeDetails: string;
                detailsClosed: boolean;
              } | null>(
                `(() => {
                  const modal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
                  if (!modal) return null;
                  const sharedSec = modal.querySelector('[data-testid="artifact-live-approval-shared-resolvers"]');
                  const details = modal.querySelector('details');
                  const clone = modal.cloneNode(true);
                  clone.querySelectorAll('details').forEach((d) => d.remove());
                  return {
                    hasSharedSection: Boolean(sharedSec),
                    sharedText: sharedSec?.textContent ?? '',
                    hasSensitiveNote: Boolean(modal.querySelector('[data-testid="artifact-live-approval-shared-resolver-sensitive-note"]')),
                    visibleBeforeDetails: clone.textContent ?? '',
                    detailsClosed: Boolean(details && !details.hasAttribute('open')),
                  };
                })()`,
              ),
            );

            expect(approvalInfo.hasSharedSection).toBe(true);
            expect(approvalInfo.sharedText).toContain('Internal Ops Sign-In');
            expect(approvalInfo.sharedText).toContain('api.internal.local');
            expect(approvalInfo.sharedText).toContain('metrics.internal.local');
            expect(approvalInfo.hasSensitiveNote).toBe(true);
            expect(approvalInfo.detailsClosed).toBe(true);
            for (const jargon of FORBIDDEN_DEFAULT_JARGON) {
              expect(approvalInfo.visibleBeforeDetails).not.toContain(jargon);
            }

            await captureEvidenceIfEnabled(page, 'issue-300-approval-shared-resolver.png');

            // Confirm activation and verify card transitions to active with 0 console errors
            await page.evalJson<boolean>(
              `(() => {
                document.querySelector('[data-testid="artifact-live-approval-confirm"]')?.click();
                return true;
              })()`,
            );
            await waitForCondition(async () =>
              page.evalJson<boolean>(
                `document.querySelector('[data-widget-id="${PENDING_ARTIFACT_ID}"]')?.getAttribute('data-artifact-live-status') === 'active'`,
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
