import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

interface BoxRect {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  pinned: boolean;
  inPinnedLayer: boolean;
  inStageLayer: boolean;
}

function rectsOverlap(a: BoxRect, b: BoxRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

async function capturePng(
  cdp: { send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> },
  filePath: string,
): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
}

describe('L3: Backend Placement Authority Browser E2E (Issue #428)', () => {
  browserIt(
    'places 5 consecutive cards including 1 defaultPinned card without overlap, avoids agent-delivered artifacts, and runs cleanly in preview mode',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            // Seed 1 defaultPinned custom widget + clean default canvas + focus canvas with ACP & Agent-delivered artifact
            await page.evalJson(`(() => {
              const pinnedPkg = {
                manifest: {
                  schemaVersion: '1.0',
                  id: 'com.pulsehub.custom.pinned-note',
                  name: 'Pinned Quick Note',
                  version: '0.1.0',
                  author: 'test',
                  renderer: 'schema',
                  defaultSize: { w: 300, h: 160 },
                  topics: [],
                  sources: [],
                  permissions: { network: [] },
                  configSchema: {},
                  actions: [],
                  defaultPinned: true,
                },
                viewJs: 'export function render() { return false; }',
              };
              const artifactPkg = {
                manifest: {
                  schemaVersion: '1.0',
                  id: 'com.pulsehub.artifact.spec-doc',
                  name: 'Architecture Note',
                  version: '0.1.0',
                  author: 'acp:canvas_deliver',
                  renderer: 'schema',
                  defaultSize: { w: 420, h: 320 },
                  topics: [],
                  sources: [],
                  permissions: { network: [] },
                  configSchema: {},
                  actions: [],
                  allowAiRead: true,
                  artifact: {
                    kind: 'markdown',
                    sourceSessionId: 'acp-agent-1',
                    artifactId: 'spec-doc',
                    version: 1,
                    liveStatus: 'static',
                  },
                },
                viewJs: 'export function render() { return false; }',
              };
              window.localStorage.setItem(
                ${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)},
                JSON.stringify([pinnedPkg, artifactPkg]),
              );
              window.localStorage.setItem(
                ${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)},
                JSON.stringify({
                  default: [],
                  focus: [
                    {
                      canvasId: 'focus',
                      widgetId: 'com.pulsehub.artifact.spec-doc',
                      x: 460,
                      y: 80,
                      w: 420,
                      h: 320,
                      visible: true,
                      zIndex: 2,
                      pinned: false,
                    },
                  ],
                }),
              );
              window.localStorage.setItem(
                ${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)},
                JSON.stringify([
                  {
                    sessionId: 'acp-agent-1',
                    canvasId: 'focus',
                    title: 'Backend Agent',
                    engine: 'codex',
                    cwd: '/tmp/workspace',
                    x: 60,
                    y: 80,
                    w: 360,
                    h: 440,
                    visible: true,
                    zIndex: 1,
                    pinned: false,
                    status: 'idle',
                    permissionMode: 'ask',
                    timeline: [],
                    archived: false,
                    archivedAt: null,
                    createdAt: 100,
                    updatedAt: 100,
                  },
                ]),
              );
              window.localStorage.setItem(
                ${JSON.stringify(PREVIEW_STATES_KEY)},
                JSON.stringify({
                  'com.pulsehub.custom.pinned-note': {
                    title: 'Pinned Quick Note',
                    blocks: [{ type: 'callout', tone: 'accent', title: 'Pinned', text: 'Always visible in viewport slot.' }],
                  },
                  'com.pulsehub.artifact.spec-doc': {
                    title: 'Architecture Note',
                    subtitle: 'Delivered by Backend Agent',
                    blocks: [{ type: 'markdown', content: '## Deliverable\\n\\nPlaced by backend authority.' }],
                  },
                }),
              );
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open "+ Add Card" popover and sequentially add 4 builtin cards + 1 defaultPinned card
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(`Boolean(document.querySelector('.add-card-popover'))`, 5_000, 50);

            const catalogSlugs = ['focus-clock', 'dev-ports', 'disk-power', 'world-clock'];
            for (const slug of catalogSlugs) {
              await page.waitFor(
                `(() => {
                  const row = document.querySelector('.add-card-popover [data-catalog-slug="' + ${JSON.stringify(slug)} + '"]');
                  const btn = row?.querySelector('button');
                  return Boolean(btn && !btn.disabled);
                })()`,
                10_000,
                50,
              );
              const clicked = await page.evalJson<boolean>(`(() => {
                const row = document.querySelector('.add-card-popover [data-catalog-slug="' + ${JSON.stringify(slug)} + '"]');
                const btn = row?.querySelector('button');
                if (!btn || btn.disabled) return false;
                btn.click();
                return true;
              })()`);
              expect(clicked).toBe(true);
              await page.waitFor(
                `Boolean(document.querySelector('[data-widget-id="com.pulsehub.' + ${JSON.stringify(slug)} + '"]'))`,
                10_000,
                50,
              );
            }

            // Click Add on the installed defaultPinned card ("Pinned Quick Note")
            const pinnedClicked = await page.evalJson<boolean>(`(() => {
              const rows = Array.from(document.querySelectorAll('.add-card-popover .canvas-popover-row'));
              const target = rows.find((r) => (r.querySelector('.canvas-popover-name')?.textContent || '').includes('Pinned Quick Note'));
              const btn = target?.querySelector('button.canvas-popover-action-add');
              if (!btn) return false;
              btn.click();
              return true;
            })()`);
            expect(pinnedClicked).toBe(true);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="com.pulsehub.custom.pinned-note"]'))`,
              10_000,
              50,
            );

            // Close popover
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(250);

            const cardRects = await page.evalJson<BoxRect[]>(`(() => {
              return Array.from(document.querySelectorAll('.widget-frame[data-widget-id]')).map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  id: el.getAttribute('data-widget-id') || '',
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                  pinned: el.getAttribute('data-pinned') === 'true',
                  inPinnedLayer: Boolean(el.closest('.pinned-cards-layer')),
                  inStageLayer: Boolean(el.closest('.hybrid-canvas-stage')),
                };
              });
            })()`);

            expect(cardRects.length).toBe(5);
            const stageCards = cardRects.filter((c) => !c.pinned);
            const pinnedCards = cardRects.filter((c) => c.pinned);
            expect(stageCards.length).toBe(4);
            expect(pinnedCards.length).toBe(1);

            for (const sc of stageCards) {
              expect(sc.inStageLayer).toBe(true);
              expect(sc.inPinnedLayer).toBe(false);
            }
            for (let i = 0; i < stageCards.length; i += 1) {
              for (let j = i + 1; j < stageCards.length; j += 1) {
                expect(
                  rectsOverlap(stageCards[i], stageCards[j]),
                  `stage cards overlap: ${stageCards[i].id} vs ${stageCards[j].id}`,
                ).toBe(false);
              }
            }

            const pinnedCard = pinnedCards[0];
            expect(pinnedCard.id).toBe('com.pulsehub.custom.pinned-note');
            expect(pinnedCard.inPinnedLayer).toBe(true);
            expect(pinnedCard.inStageLayer).toBe(false);
            expect(pinnedCard.top).toBeGreaterThanOrEqual(72);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-428-sequential-placement.png'),
              );
            }

            // 2. Switch to "focus" canvas containing ACP session + Agent-delivered artifact, then manually add a card
            await page.evalJson(`(() => {
              const tabs = Array.from(document.querySelectorAll('.canvas-tab-btn'));
              tabs[1]?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-session-id="acp-agent-1"]') && document.querySelector('[data-widget-id="com.pulsehub.artifact.spec-doc"]'))`,
              10_000,
              50,
            );

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(`Boolean(document.querySelector('.add-card-popover'))`, 5_000, 50);

            const addedOnFocus = await page.evalJson<boolean>(`(() => {
              const row = document.querySelector('.add-card-popover [data-catalog-slug="endpoint-uptime"]');
              const btn = row?.querySelector('button');
              if (!btn || btn.disabled) return false;
              btn.click();
              return true;
            })()`);
            expect(addedOnFocus).toBe(true);
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="com.pulsehub.endpoint-uptime"]'))`,
              10_000,
              50,
            );

            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(250);

            const focusRects = await page.evalJson<BoxRect[]>(`(() => {
              return Array.from(
                document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id], .hybrid-canvas-stage .acp-session-card[data-session-id]'),
              ).map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  id: el.getAttribute('data-widget-id') || el.getAttribute('data-session-id') || '',
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                  pinned: el.getAttribute('data-pinned') === 'true',
                  inPinnedLayer: false,
                  inStageLayer: true,
                };
              });
            })()`);

            expect(focusRects.length).toBe(3);
            for (let i = 0; i < focusRects.length; i += 1) {
              for (let j = i + 1; j < focusRects.length; j += 1) {
                expect(
                  rectsOverlap(focusRects[i], focusRects[j]),
                  `focus canvas cards overlap: ${focusRects[i].id} vs ${focusRects[j].id}`,
                ).toBe(false);
              }
            }

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-428-artifact-avoidance.png'),
              );
            }

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
