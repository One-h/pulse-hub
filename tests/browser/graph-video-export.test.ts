import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

function buildVideoExportFixture() {
  const widgetId = 'com.pulsehub.artifact.graph-video-export-demo';
  const emptyWidgetId = 'com.pulsehub.artifact.graph-video-export-empty';
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1_700_000_001_000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-investigate', title: 'Investigation', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1_700_000_001_010,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-resolution', title: 'Resolution', tone: 'success' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1_700_000_002_000,
      actor: 'Antigravity',
      note: 'Inspect timeout traces in worker pool',
      op: {
        op: 'add_node',
        id: 'n-trace',
        title: 'Worker Timeout Trace',
        summary: 'P99 latency spikes during cold bursts',
        status: 'exploring',
        groupId: 'g-investigate',
        fileRef: 'src/worker/pool.ts:88',
      },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1_700_000_003_000,
      actor: 'Antigravity',
      op: {
        op: 'update_node',
        id: 'n-trace',
        status: 'verified',
        reason: 'Reproduced under 40 concurrent tasks',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1_700_000_004_000,
      actor: 'Antigravity',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Confirmed',
        summary: 'Queue starvation fixed by bounded concurrency',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1_700_000_005_000,
      actor: 'Antigravity',
      note: 'Ship bounded queue fix',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Bounded Task Queue',
        summary: 'Cap parallel frames and release idle workers',
        status: 'decided',
        groupId: 'g-resolution',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1_700_000_005_010,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-trace',
        to: 'n-fix',
        kind: 'leads_to',
        label: 'fixes',
      },
    },
  ];

  return {
    widgetId,
    emptyWidgetId,
    canvases: [{ id: 'default', name: 'Workspace', sortOrder: 0 }],
    customWidgets: [
      {
        manifest: {
          schemaVersion: '1.0',
          id: widgetId,
          name: 'Incident Replay Graph',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 580, h: 430 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            artifactId: 'incident-replay-demo',
            version: 1,
          },
        },
        logicJs: 'export function toContext(state) { return state; }',
        viewJs: 'export function render() { return false; }',
        viewHtml: null,
      },
      {
        manifest: {
          schemaVersion: '1.0',
          id: emptyWidgetId,
          name: 'Empty Graph',
          version: '0.1.0',
          author: 'acp:canvas_deliver',
          renderer: 'schema',
          defaultSize: { w: 360, h: 280 },
          topics: [],
          sources: [],
          permissions: { network: [], commands: [] },
          configSchema: {},
          actions: [],
          allowAiRead: true,
          artifact: {
            kind: 'graph',
            artifactId: 'empty-replay-demo',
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
          x: 80,
          y: 90,
          w: 580,
          h: 430,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: emptyWidgetId,
          x: 700,
          y: 90,
          w: 360,
          h: 280,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
      ],
    },
    states: {
      [widgetId]: {
        title: 'Incident Replay Graph',
        graph: {
          artifactId: 'incident-replay-demo',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: 1_700_000_000_000 }],
          opsByBranch: { main: ops },
        },
      },
      [emptyWidgetId]: {
        title: 'Empty Graph',
        graph: {
          artifactId: 'empty-replay-demo',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: 1_700_000_000_000 }],
          opsByBranch: { main: [] },
        },
      },
    },
  };
}

describe('L3: Living Graph HD Replay Video Export Browser E2E', () => {
  browserIt(
    'enforces empty-graph disable, shows live progress, supports clean cancellation, completes real MediaRecorder export in Focus modal, and falls back gracefully when unsupported',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            const fixture = buildVideoExportFixture();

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

            // 1. Empty graph: expand replay bar -> export video button must be disabled
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.emptyWidgetId}"] [data-testid="graph-replay-toggle-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.emptyWidgetId}"] [data-testid="graph-export-video-btn"]'))`,
              5_000,
            );
            const emptyDisabled = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-widget-id="${fixture.emptyWidgetId}"] [data-testid="graph-export-video-btn"]')?.hasAttribute('disabled'))`,
            );
            expect(emptyDisabled).toBe(true);

            // 2. Non-empty card: expand replay bar -> trigger export -> verify progress -> cancel cleanly
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-replay-toggle-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-export-video-btn"]'))`,
              5_000,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-export-video-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `(() => {
                const card = document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]');
                const prog = card?.querySelector('[data-testid="graph-export-progress"]');
                return card?.getAttribute('data-graph-export-state') === 'exporting' && Boolean(prog?.textContent?.includes('/'));
              })()`,
              8_000,
            );

            // Click cancel while exporting -> must immediately reset to idle without errors
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-export-cancel-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-export-state') === 'idle'`,
              5_000,
            );

            // 3. Open Focus modal -> verify toolbar & replay export buttons -> export real video at 2x speed
            await page.evalJson(`(() => {
              document.querySelector('[data-widget-id="${fixture.widgetId}"] [data-testid="graph-expand-focus-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toolbar-export-video-btn"]'))`,
              8_000,
            );

            // Install non-invasive download observer to inspect the real Blob generated by MediaRecorder
            await page.evalJson(`(() => {
              window.__exportedDownloads = [];
              const origCreateObjectURL = URL.createObjectURL.bind(URL);
              URL.createObjectURL = (obj) => {
                const url = origCreateObjectURL(obj);
                if (obj instanceof Blob) {
                  window.__lastExportBlobInfo = { size: obj.size, type: obj.type, url };
                }
                return url;
              };
              const origClick = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function (...args) {
                if (this.download) {
                  window.__exportedDownloads.push({
                    download: this.download,
                    href: this.href,
                  });
                  return;
                }
                return origClick.apply(this, args);
              };
              return true;
            })()`);

            // Cycle playback speed 1x -> 1.5x -> 2x so video export completes briskly
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-replay-speed-btn"]');
              btn?.click();
              btn?.click();
              return btn?.getAttribute('data-speed') ?? '';
            })()`);

            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-replay-speed-btn"]')?.getAttribute('data-speed') === '2'`,
              5_000,
            );

            // Trigger export from Focus modal toolbar button
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toolbar-export-video-btn"]')?.click();
              return true;
            })()`);

            // Confirm exporting state and toolbar progress appear
            await page.waitFor(
              `(() => {
                const card = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"]');
                return card?.getAttribute('data-graph-export-state') === 'exporting' &&
                  Boolean(card?.querySelector('[data-testid="graph-toolbar-export-progress"]'));
              })()`,
              8_000,
            );

            // Wait for real MediaRecorder export to finish and show completion feedback
            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="artifact-graph-card"]')?.getAttribute('data-graph-export-state') === 'done'`,
              25_000,
            );

            const exportOutcome = await page.evalJson<{
              feedbackStatus: string | null;
              feedbackText: string;
              downloads: Array<{ download: string; href: string }>;
              blobInfo: { size: number; type: string; url: string } | null;
            }>(`(() => {
              const fb = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-export-feedback"]');
              return {
                feedbackStatus: fb?.getAttribute('data-export-status') ?? null,
                feedbackText: fb?.textContent ?? '',
                downloads: window.__exportedDownloads ?? [],
                blobInfo: window.__lastExportBlobInfo ?? null,
              };
            })()`);

            expect(exportOutcome.feedbackStatus).toBe('done');
            expect(exportOutcome.downloads.length).toBe(1);
            expect(exportOutcome.downloads[0].download).toMatch(
              /^incident-replay-demo-replay\.(mp4|webm)$/,
            );
            expect(exportOutcome.feedbackText).toContain(exportOutcome.downloads[0].download);
            expect(exportOutcome.blobInfo).not.toBeNull();
            expect(exportOutcome.blobInfo!.size).toBeGreaterThan(500);
            expect(exportOutcome.blobInfo!.type).toMatch(/^video\/(mp4|webm)/);

            // Dismiss feedback banner
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-export-dismiss-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `!document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-export-feedback"]')`,
              5_000,
            );

            // 4. Unsupported encoder graceful bilingual error feedback (no technical jargon)
            await page.evalJson(`(() => {
              window.__origIsTypeSupported = MediaRecorder.isTypeSupported;
              MediaRecorder.isTypeSupported = () => false;
              if (typeof window.VideoEncoder === 'function') {
                window.__origIsConfigSupported = window.VideoEncoder.isConfigSupported;
                window.VideoEncoder.isConfigSupported = async () => ({ supported: false });
              }
              document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-toolbar-export-video-btn"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-export-feedback"]')?.getAttribute('data-export-status') === 'error'`,
              5_000,
            );

            const errorText = await page.evalJson<string>(`(() => {
              const txt = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="graph-export-feedback"]')?.textContent ?? '';
              if (window.__origIsTypeSupported) {
                MediaRecorder.isTypeSupported = window.__origIsTypeSupported;
              }
              if (window.__origIsConfigSupported && typeof window.VideoEncoder === 'function') {
                window.VideoEncoder.isConfigSupported = window.__origIsConfigSupported;
              }
              return txt;
            })()`);

            expect(errorText.trim().length).toBeGreaterThan(0);
            expect(errorText).not.toContain('MediaRecorder');
            expect(errorText).not.toContain('WebCodecs');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
