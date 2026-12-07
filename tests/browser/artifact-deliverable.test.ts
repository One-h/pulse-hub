import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const DELIVERED_PACKAGES = [
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.artifact.arch-rfc',
      name: 'Architecture RFC',
      version: '0.2.0',
      author: 'acp:canvas_deliver',
      renderer: 'schema',
      defaultSize: { w: 400, h: 250 },
      topics: [],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'markdown',
        sourceSessionId: 'acp-worker-spec',
        artifactId: 'arch-rfc',
        version: 2,
        sourceUrl: 'https://github.com/One-h/pulse-hub/issues/174',
        sourcePath: '/tmp/workspace/docs/rfc.md',
      },
    },
    logicJs: 'export function toContext(state) { return state; }',
    viewJs: 'export function render() { return false; }',
    viewHtml: null,
  },
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.artifact.ui-proto',
      name: 'Latency Prototype',
      version: '0.1.0',
      author: 'acp:canvas_deliver',
      renderer: 'html-sandbox',
      defaultSize: { w: 400, h: 240 },
      topics: [],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'html',
        sourceSessionId: 'acp-worker-spec',
        artifactId: 'ui-proto',
        version: 1,
        sourceUrl: 'https://github.com/One-h/pulse-hub/issues/174',
      },
    },
    logicJs: 'export function toContext(state) { return state; }',
    viewJs: '',
    viewHtml:
      '<!doctype html><html><body style="font-family:system-ui;padding:12px;margin:0;color:var(--ph-text-primary);background:var(--ph-surface);"><h3 style="margin:0 0 8px;">Interactive Demo</h3><button id="proto-btn" style="padding:6px 12px;border-radius:6px;cursor:pointer;">Count: <span id="cnt">0</span></button><script>let c=0;document.getElementById("proto-btn").addEventListener("click",()=>{c+=1;document.getElementById("cnt").textContent=String(c);});</script></body></html>',
  },
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.artifact.pr-174',
      name: 'PR #174 Deliverables',
      version: '0.1.0',
      author: 'acp:canvas_deliver',
      renderer: 'schema',
      defaultSize: { w: 400, h: 240 },
      topics: [],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'pr',
        sourceSessionId: 'acp-worker-spec',
        artifactId: 'pr-174',
        version: 1,
        sourceUrl: 'https://github.com/One-h/pulse-hub/pull/174',
      },
    },
    logicJs: 'export function toContext(state) { return state; }',
    viewJs: 'export function render() { return false; }',
    viewHtml: null,
  },
];

const DELIVERED_STATES = {
  'com.pulsehub.artifact.arch-rfc': {
    title: 'Architecture RFC',
    subtitle: 'Schema-first deliverable cards',
    badge: 'MD',
    badgeTone: 'accent',
    blocks: [
      {
        type: 'markdown',
        content:
          '# Deliverable Cards\n\nIndependent lifecycle on canvas.\n\n```ts\nexport const version = 2;\n```',
      },
    ],
  },
  'com.pulsehub.artifact.ui-proto': {
    title: 'Latency Prototype',
    artifactId: 'ui-proto',
    version: 1,
  },
  'com.pulsehub.artifact.pr-174': {
    title: 'PR #174 Deliverables',
    subtitle: '#174 · feat/issue-174 → main',
    badge: 'OPEN',
    badgeTone: 'accent',
    blocks: [
      {
        type: 'row',
        gap: 'sm',
        children: [
          { type: 'kpi', label: 'Files', value: 14, tone: 'accent' },
          { type: 'kpi', label: 'Diff', value: '+820 / -45', tone: 'success' },
          { type: 'kpi', label: 'CI', value: 'passed', tone: 'success' },
        ],
      },
      {
        type: 'checklist',
        label: 'Verification',
        items: [
          { id: 'c1', label: 'Schema sync', checked: true },
          { id: 'c2', label: 'Browser E2E', checked: true },
        ],
      },
    ],
    pr: {
      number: 174,
      title: 'PR #174 Deliverables',
      url: 'https://github.com/One-h/pulse-hub/pull/174',
      status: 'open',
      summary: 'Adds canvas_deliver artifacts.',
    },
  },
};

describe('L3: Artifact Deliverables Lineage, Focus Reader, Independent Lifecycle & 0-FPS Idle', () => {
  browserIt(
    'renders MD/HTML/PR artifact cards with delivery connectors, family spotlight, focus fullscreen modal, and graceful source archive degradation with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });

            const seedPayload = {
              canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
              sessions: [
                {
                  sessionId: 'acp-lead',
                  canvasId: 'default',
                  title: 'Lead Coordinator',
                  engine: 'claude',
                  cwd: '/tmp/workspace/pulse-hub',
                  x: 40,
                  y: 90,
                  w: 300,
                  h: 220,
                  visible: true,
                  zIndex: 1,
                  pinned: false,
                  status: 'done',
                  createdAt: 1000,
                  updatedAt: 1000,
                },
                {
                  sessionId: 'acp-worker-spec',
                  canvasId: 'default',
                  title: 'Spec Worker',
                  engine: 'codex',
                  cwd: '/tmp/workspace/pulse-hub',
                  parentSessionId: 'acp-lead',
                  x: 390,
                  y: 90,
                  w: 300,
                  h: 220,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                  status: 'done',
                  createdAt: 1001,
                  updatedAt: 1001,
                },
                {
                  sessionId: 'acp-solo',
                  canvasId: 'default',
                  title: 'Unrelated Session',
                  engine: 'claude',
                  cwd: '/tmp/workspace/other',
                  x: 40,
                  y: 380,
                  w: 300,
                  h: 180,
                  visible: true,
                  zIndex: 3,
                  pinned: false,
                  status: 'idle',
                  createdAt: 1002,
                  updatedAt: 1002,
                },
              ],
              packages: DELIVERED_PACKAGES,
              layouts: {
                default: [
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.arch-rfc',
                    x: 750,
                    y: 90,
                    w: 380,
                    h: 210,
                    visible: true,
                    zIndex: 4,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.ui-proto',
                    x: 750,
                    y: 350,
                    w: 380,
                    h: 200,
                    visible: true,
                    zIndex: 5,
                    pinned: false,
                  },
                  {
                    canvasId: 'default',
                    widgetId: 'com.pulsehub.artifact.pr-174',
                    x: 390,
                    y: 380,
                    w: 310,
                    h: 220,
                    visible: true,
                    zIndex: 6,
                    pinned: false,
                  },
                ],
              },
              states: DELIVERED_STATES,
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

            await page.navigate(baseUrl, { waitAfterLoadMs: 650 });

            // 1. Verify all 3 artifact cards mount with source bar, kind badges, version pills, and clickable source links
            const cardSummary = await page.evalJson<
              Array<{
                id: string | null;
                kind: string | null;
                version: string | null;
                hasSourceBar: boolean;
                hasVersionPill: boolean;
                sourceTag: string | null;
                sourceStatus: string | null;
                hasFocusBtn: boolean;
                hasCopyBtn: boolean;
                linkHref: string | null;
              }>
            >(
              `(() => {
                const cards = Array.from(document.querySelectorAll('[data-artifact-card="true"]'));
                return cards.map((card) => ({
                  id: card.getAttribute('data-widget-id'),
                  kind: card.getAttribute('data-artifact-kind'),
                  version: card.getAttribute('data-artifact-version'),
                  hasSourceBar: Boolean(card.querySelector('[data-testid="artifact-source-bar"]')),
                  hasVersionPill: Boolean(card.querySelector('[data-testid="artifact-version-pill"]')),
                  sourceTag: card.querySelector('[data-testid="artifact-source-session-link"]')?.tagName ?? null,
                  sourceStatus: card.querySelector('[data-testid="artifact-source-session-link"]')?.getAttribute('data-source-status') ?? null,
                  hasFocusBtn: Boolean(card.querySelector('[data-testid="artifact-focus-btn"]')),
                  hasCopyBtn: Boolean(card.querySelector('[data-testid="artifact-copy-btn"]')),
                  linkHref: card.querySelector('[data-testid="artifact-open-url-btn"]')?.getAttribute('href') ?? null,
                }));
              })()`,
            );

            expect(cardSummary).toHaveLength(3);
            for (const entry of cardSummary) {
              expect(entry.hasSourceBar).toBe(true);
              expect(entry.hasVersionPill).toBe(true);
              expect(entry.sourceTag).toBe('BUTTON');
              expect(entry.sourceStatus).toBe('same-canvas');
              expect(entry.hasFocusBtn).toBe(true);
              expect(entry.hasCopyBtn).toBe(true);
              expect(entry.linkHref?.startsWith('https://')).toBe(true);
            }

            // 2. Verify delivery connector pixels are drawn on .global-pulse-canvas between worker and MD artifact
            const connectorPixels = await page.evalJson<number>(
              `(() => {
                const canvas = document.querySelector('.global-pulse-canvas');
                const worker = document.querySelector('[data-session-id="acp-worker-spec"]');
                const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"]');
                if (!canvas || !worker || !mdCard) return -1;
                const ctx = canvas.getContext('2d');
                if (!ctx) return -1;
                const cRect = canvas.getBoundingClientRect();
                const wRect = worker.getBoundingClientRect();
                const mRect = mdCard.getBoundingClientRect();
                const dpr = canvas.width / Math.max(1, cRect.width);
                const x0 = Math.max(0, Math.floor((wRect.right - cRect.left) * dpr));
                const x1 = Math.min(canvas.width - 1, Math.ceil((mRect.left - cRect.left) * dpr));
                const y0 = Math.max(0, Math.floor((Math.min(wRect.top, mRect.top) - cRect.top) * dpr));
                const y1 = Math.min(canvas.height - 1, Math.ceil((Math.max(wRect.bottom, mRect.bottom) - cRect.top) * dpr));
                if (x1 <= x0 || y1 <= y0) return 0;
                const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
                let nonZero = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > 12) nonZero += 1;
                }
                return nonZero;
              })()`,
            );
            expect(connectorPixels).toBeGreaterThan(20);

            // 3. Hovering the MD artifact card spotlights root -> worker -> artifacts and dims unrelated solo card
            await page.evalJson<boolean>(
              `(() => {
                const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"]');
                mdCard?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
                mdCard?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                return true;
              })()`,
            );
            await sleep(180);

            const spotlightState = await page.evalJson<{
              leadHighlighted: string | null;
              workerHighlighted: string | null;
              mdHighlighted: string | null;
              prHighlighted: string | null;
              soloDimmed: string | null;
            }>(
              `(() => ({
                leadHighlighted: document.querySelector('[data-session-id="acp-lead"]')?.getAttribute('data-lineage-highlighted') ?? null,
                workerHighlighted: document.querySelector('[data-session-id="acp-worker-spec"]')?.getAttribute('data-lineage-highlighted') ?? null,
                mdHighlighted: document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"]')?.getAttribute('data-lineage-highlighted') ?? null,
                prHighlighted: document.querySelector('[data-widget-id="com.pulsehub.artifact.pr-174"]')?.getAttribute('data-lineage-highlighted') ?? null,
                soloDimmed: document.querySelector('[data-session-id="acp-solo"]')?.getAttribute('data-lineage-dimmed') ?? null,
              }))()`,
            );
            expect(spotlightState.leadHighlighted).toBe('true');
            expect(spotlightState.workerHighlighted).toBe('true');
            expect(spotlightState.mdHighlighted).toBe('true');
            expect(spotlightState.prHighlighted).toBe('true');
            expect(spotlightState.soloDimmed).toBe('true');

            // Unhover and confirm spotlight clears
            await page.evalJson<boolean>(
              `(() => {
                const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"]');
                mdCard?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
                mdCard?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
                return true;
              })()`,
            );
            await sleep(240);

            // 4. Verify strict 0-FPS idle behavior on global-pulse-canvas after highlight settles
            const idleDrawDelta = await page.evalJson<number>(
              `(async () => {
                const canvas = document.querySelector('.global-pulse-canvas');
                if (!canvas) return -1;
                const ctx = canvas.getContext('2d');
                if (!ctx) return -1;
                let clearCount = 0;
                const origClear = ctx.clearRect.bind(ctx);
                ctx.clearRect = (...args) => {
                  clearCount += 1;
                  return origClear(...args);
                };
                await new Promise((r) => setTimeout(r, 320));
                ctx.clearRect = origClear;
                return clearCount;
              })()`,
            );
            expect(idleDrawDelta).toBe(0);

            // 5. Open fullscreen focus modal for Markdown artifact & verify close via Escape
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"] [data-testid="artifact-focus-btn"]');
                btn?.click();
                return Boolean(btn);
              })()`,
            );
            await sleep(160);

            const mdFocusInfo = await page.evalJson<{
              open: boolean;
              kind: string | null;
              version: string | null;
              hasCodeBlock: boolean;
              hasSafeLink: boolean;
              hasDevMeta: boolean;
            }>(
              `(() => {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                return {
                  open: Boolean(modal),
                  kind: modal?.getAttribute('data-artifact-kind') ?? null,
                  version: modal?.getAttribute('data-artifact-version') ?? null,
                  hasCodeBlock: Boolean(modal?.querySelector('pre code')),
                  hasSafeLink: modal?.querySelector('[data-testid="artifact-focus-open-url-btn"]')?.getAttribute('href')?.startsWith('https://') ?? false,
                  hasDevMeta: Boolean(modal?.querySelector('[data-testid="artifact-focus-dev-meta"]')),
                };
              })()`,
            );
            expect(mdFocusInfo.open).toBe(true);
            expect(mdFocusInfo.kind).toBe('markdown');
            expect(mdFocusInfo.version).toBe('2');
            expect(mdFocusInfo.hasCodeBlock).toBe(true);
            expect(mdFocusInfo.hasSafeLink).toBe(true);
            expect(mdFocusInfo.hasDevMeta).toBe(false);

            await page.evalJson<boolean>(
              `(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                return true;
              })()`,
            );
            await sleep(140);
            const closedAfterEsc = await page.evalJson<boolean>(
              `!document.querySelector('[data-testid="artifact-focus-modal"]')`,
            );
            expect(closedAfterEsc).toBe(true);

            // 6. Open fullscreen focus modal for HTML artifact & verify strict sandbox iframe renders
            await page.evalJson<boolean>(
              `(() => {
                const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.ui-proto"] [data-testid="artifact-focus-btn"]');
                btn?.click();
                return Boolean(btn);
              })()`,
            );
            await sleep(260);

            const htmlFocusInfo = await page.evalJson<{
              open: boolean;
              kind: string | null;
              sandboxAttr: string | null;
              hasSrcdoc: boolean;
            }>(
              `(() => {
                const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
                const iframe = modal?.querySelector('iframe.html-sandbox-iframe');
                return {
                  open: Boolean(modal),
                  kind: modal?.getAttribute('data-artifact-kind') ?? null,
                  sandboxAttr: iframe?.getAttribute('sandbox') ?? null,
                  hasSrcdoc: Boolean(iframe?.getAttribute('srcdoc')?.includes('Interactive Demo')),
                };
              })()`,
            );
            expect(htmlFocusInfo.open).toBe(true);
            expect(htmlFocusInfo.kind).toBe('html');
            expect(htmlFocusInfo.sandboxAttr).toBe('allow-scripts');
            expect(htmlFocusInfo.hasSrcdoc).toBe(true);

            await page.evalJson<boolean>(
              `(() => {
                const closeBtn = document.querySelector('[data-testid="artifact-focus-close-btn"]');
                closeBtn?.click();
                return Boolean(closeBtn);
              })()`,
            );
            await sleep(140);

            // 7. Archive the source ACP session and verify artifact cards remain intact with degraded static source bar
            await page.evalJson<boolean>(
              `(() => {
                const key = ${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)};
                const raw = window.localStorage.getItem(key);
                if (!raw) return false;
                const list = JSON.parse(raw);
                const next = list.map((s) =>
                  s.sessionId === 'acp-worker-spec'
                    ? { ...s, visible: false, archived: true, archivedAt: Date.now() }
                    : s,
                );
                window.localStorage.setItem(key, JSON.stringify(next));
                return true;
              })()`,
            );

            await page.navigate(baseUrl, { waitAfterLoadMs: 550 });

            const afterArchive = await page.evalJson<{
              workerVisible: boolean;
              artifactCount: number;
              sourceTag: string | null;
              sourceStatus: string | null;
            }>(
              `(() => {
                const workerCard = document.querySelector('[data-session-id="acp-worker-spec"]');
                const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc"]');
                const link = mdCard?.querySelector('[data-testid="artifact-source-session-link"]');
                return {
                  workerVisible: Boolean(workerCard),
                  artifactCount: document.querySelectorAll('[data-artifact-card="true"]').length,
                  sourceTag: link?.tagName ?? null,
                  sourceStatus: link?.getAttribute('data-source-status') ?? null,
                };
              })()`,
            );
            expect(afterArchive.workerVisible).toBe(false);
            expect(afterArchive.artifactCount).toBe(3);
            expect(afterArchive.sourceTag).toBe('SPAN');
            expect(afterArchive.sourceStatus).toBe('archived');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
  );
});
