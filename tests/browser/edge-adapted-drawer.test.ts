import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

interface CardBox {
  id: string;
  kind: 'widget' | 'acp';
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  pinned: boolean;
  edgePromoted: boolean;
  inStageLayer: boolean;
  inPinnedLayer: boolean;
}

describe('L3: Edge-Adapted Pinned + ACP Unified Layout, Drawer Width Deduction & AcpDrawer Tool Grouping (Issue #108)', () => {
  browserIt(
    'promotes pinned card to top of edge single-column alongside ACP cards, deducts right Agent drawer width, collapses 20+ drawer tool calls, and restores pinned floating state cleanly',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const ready = await page.waitFor<boolean>(
              `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]').length >= 2)`,
            );
            expect(ready).toBe(true);

            // 1. Create an ACP session card via language-agnostic selectors and pin first widget card
            const setup = await page.evalJson<{
              pinnedWidgetId: string;
              stageWidgetId: string;
              acpSessionId: string;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              await delay(90);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/edge-agent');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await delay(140);

              const widgets = Array.from(document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]'));
              const pinnedWidgetId = widgets[0].getAttribute('data-widget-id');
              const stageWidgetId = widgets[1].getAttribute('data-widget-id');
              const acpCard = document.querySelector('.acp-session-card[data-session-id]');
              const acpSessionId = acpCard ? acpCard.getAttribute('data-session-id') : '';

              document.querySelector('[data-pin-btn="' + pinnedWidgetId + '"]').click();
              await delay(140);

              return { pinnedWidgetId, stageWidgetId, acpSessionId };
            })()`);

            expect(setup.pinnedWidgetId).toBeTruthy();
            expect(setup.stageWidgetId).toBeTruthy();
            expect(setup.acpSessionId).toBeTruthy();

            const readBoxes = (): Promise<CardBox[]> =>
              page.evalJson<CardBox[]>(`Array.from(document.querySelectorAll('.widget-frame')).map((el) => {
                const r = el.getBoundingClientRect();
                const widgetId = el.getAttribute('data-widget-id');
                const sessionId = el.getAttribute('data-session-id');
                return {
                  id: widgetId || sessionId || '',
                  kind: sessionId ? 'acp' : 'widget',
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                  pinned: el.getAttribute('data-pinned') === 'true',
                  edgePromoted: el.getAttribute('data-edge-pinned-promoted') === 'true',
                  inStageLayer: Boolean(el.closest('.hybrid-canvas-stage')),
                  inPinnedLayer: Boolean(el.closest('.pinned-cards-layer')),
                };
              })`);

            const beforeEdgeBoxes = await readBoxes();
            const originalPinned = beforeEdgeBoxes.find((b) => b.id === setup.pinnedWidgetId)!;
            expect(originalPinned.pinned).toBe(true);
            expect(originalPinned.inPinnedLayer).toBe(true);

            // 2. Summon Right edge drawer via language-agnostic Settings -> Desktop -> Right edge preview
            await page.evalJson(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await delay(120);
              document.querySelector('[data-testid="settings-tab-desktop"]').click();
              await delay(120);
              document.querySelector('[data-edge-slot="right"] .edge-test-btn').click();
              await delay(360);
            })()`);

            const edgeState = await page.evalJson<{
              edgeMode: string | null;
              edgeAdapted: string | null;
              pinnedLayerCount: number;
            }>(`(() => ({
              edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
              edgeAdapted: document.querySelector('.hybrid-canvas-root')?.getAttribute('data-edge-adapted') ?? null,
              pinnedLayerCount: document.querySelectorAll('.pinned-cards-layer .widget-frame').length,
            }))()`);
            expect(edgeState).toEqual({
              edgeMode: 'right',
              edgeAdapted: 'true',
              pinnedLayerCount: 0,
            });

            const adaptedBoxes = (await readBoxes()).sort((a, b) => a.top - b.top);
            expect(adaptedBoxes).toHaveLength(3);
            // Promoted pinned widget is placed first at the top in stage layer
            expect(adaptedBoxes[0].id).toBe(setup.pinnedWidgetId);
            expect(adaptedBoxes[0].edgePromoted).toBe(true);
            expect(adaptedBoxes.every((b) => b.inStageLayer && !b.inPinnedLayer && !b.pinned)).toBe(true);
            // ACP card is also unified in the same single-column alignment & width with zero overlap
            expect(adaptedBoxes.some((b) => b.kind === 'acp')).toBe(true);
            for (let i = 0; i < adaptedBoxes.length; i += 1) {
              expect(Math.abs(adaptedBoxes[i].left - adaptedBoxes[0].left)).toBeLessThanOrEqual(1);
              expect(Math.abs(adaptedBoxes[i].width - adaptedBoxes[0].width)).toBeLessThanOrEqual(1);
              if (i > 0) {
                expect(adaptedBoxes[i].top).toBeGreaterThanOrEqual(adaptedBoxes[i - 1].bottom + 10);
              }
            }

            // 3. Wheel scroll moves the unified single-column list (including promoted pinned card)
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 200,
              y: 260,
              deltaX: 0,
              deltaY: 160,
            });
            await sleep(160);
            const afterScrollTop = (await readBoxes()).find((b) => b.id === setup.pinnedWidgetId)!.top;
            expect(afterScrollTop).toBeLessThan(adaptedBoxes[0].top - 40);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 200,
              y: 260,
              deltaX: 0,
              deltaY: -220,
            });
            await sleep(160);

            // 4. Open right Agent drawer -> single-column width synchronously shrinks to avoid drawer occlusion
            await page.evalJson(`document.querySelector('[data-testid="hud-agent-trigger"]').click()`);
            await sleep(320);

            const withDrawerCheck = await page.evalJson<{
              reserveAttr: number;
              drawerLeft: number;
              maxCardRight: number;
            }>(`(() => {
              const root = document.querySelector('.hybrid-canvas-root');
              const drawer = document.querySelector('.acp-drawer');
              const drawerRect = drawer.getBoundingClientRect();
              const maxCardRight = Math.max(
                ...Array.from(document.querySelectorAll('.hybrid-canvas-stage .widget-frame')).map(
                  (el) => el.getBoundingClientRect().right,
                ),
              );
              return {
                reserveAttr: Number(root?.getAttribute('data-edge-right-reserve') || '0'),
                drawerLeft: drawerRect.left,
                maxCardRight,
              };
            })()`);
            expect(withDrawerCheck.reserveAttr).toBeGreaterThan(0);
            expect(withDrawerCheck.maxCardRight).toBeLessThanOrEqual(withDrawerCheck.drawerLeft - 8);

            // 5. Stream 22 tool calls + reasoning + final answer into AcpDrawer -> collapsed by default, click expands all 22
            const drawerTimeline = await page.evalJson<{
              thoughtExpandedBefore: string | null;
              toolExpandedBefore: string | null;
              toolTriggerHeight: number;
              toolSummaryText: string;
              stepRowsWhileCollapsed: number;
              assistantVisible: boolean;
              assistantText: string;
              toolExpandedAfter: string | null;
              stepRowsAfterExpand: number;
              toolExpandedAfterSecondClick: string | null;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const events = [
                { sessionId: 'acp-drawer', kind: 'userPrompt', text: 'Inspect workspace performance' },
                { sessionId: 'acp-drawer', kind: 'thoughtChunk', text: 'Checking layout pipeline\\nGrouping tool steps' },
              ];
              for (let i = 1; i <= 22; i += 1) {
                events.push({
                  sessionId: 'acp-drawer',
                  kind: 'toolCall',
                  toolCallId: 'drawer-tc-' + i,
                  title: 'Read module_' + i + '.ts',
                  status: 'completed',
                  toolKind: 'read',
                });
              }
              events.push({
                sessionId: 'acp-drawer',
                kind: 'textChunk',
                text: 'Inspection complete: all checks passed.',
              });
              events.push({
                sessionId: 'acp-drawer',
                kind: 'turnFinished',
                stopReason: 'end_turn',
              });

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', { detail: events }));
              await delay(140);

              const drawer = document.querySelector('.acp-drawer');
              const thoughtBtn = drawer.querySelector('.acp-thought-group .acp-collapse-trigger');
              const toolBtn = drawer.querySelector('.acp-tool-group .acp-collapse-trigger');
              const assistantEl = drawer.querySelector('.acp-msg-assistant');
              const toolTriggerRect = toolBtn.getBoundingClientRect();

              const thoughtExpandedBefore = thoughtBtn?.getAttribute('aria-expanded') ?? null;
              const toolExpandedBefore = toolBtn?.getAttribute('aria-expanded') ?? null;
              const toolSummaryText = toolBtn?.textContent ?? '';
              const stepRowsWhileCollapsed = drawer.querySelectorAll('.acp-tool-step-row').length;
              const assistantText = assistantEl?.textContent ?? '';
              const assistantRect = assistantEl?.getBoundingClientRect();
              const messagesRect = drawer.querySelector('.acp-messages').getBoundingClientRect();
              const assistantVisible = Boolean(
                assistantRect &&
                assistantRect.height > 0 &&
                assistantRect.bottom <= messagesRect.bottom + 2,
              );

              toolBtn.click();
              await delay(90);
              const toolExpandedAfter = toolBtn.getAttribute('aria-expanded');
              const stepRowsAfterExpand = drawer.querySelectorAll('.acp-tool-step-row').length;

              toolBtn.click();
              await delay(80);
              const toolExpandedAfterSecondClick = toolBtn.getAttribute('aria-expanded');

              return {
                thoughtExpandedBefore,
                toolExpandedBefore,
                toolTriggerHeight: toolTriggerRect.height,
                toolSummaryText,
                stepRowsWhileCollapsed,
                assistantVisible,
                assistantText,
                toolExpandedAfter,
                stepRowsAfterExpand,
                toolExpandedAfterSecondClick,
              };
            })()`);

            expect(drawerTimeline.thoughtExpandedBefore).toBe('false');
            expect(drawerTimeline.toolExpandedBefore).toBe('false');
            expect(drawerTimeline.toolTriggerHeight).toBeLessThanOrEqual(46);
            expect(drawerTimeline.toolSummaryText).toMatch(/22 步|22 steps/);
            expect(drawerTimeline.stepRowsWhileCollapsed).toBe(0);
            expect(drawerTimeline.assistantVisible).toBe(true);
            expect(drawerTimeline.assistantText).toContain('Inspection complete: all checks passed.');
            expect(drawerTimeline.toolExpandedAfter).toBe('true');
            expect(drawerTimeline.stepRowsAfterExpand).toBe(22);
            expect(drawerTimeline.toolExpandedAfterSecondClick).toBe('false');

            // 6. Close Agent drawer and restore standard canvas -> pinned card restores exact floating state & coordinates
            await page.evalJson(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await delay(100);
              document.querySelector('.hud-status-pill').click();
              await delay(360);
            })()`);

            const restoredBoxes = await readBoxes();
            const restoredPinned = restoredBoxes.find((b) => b.id === setup.pinnedWidgetId)!;
            expect(restoredPinned.pinned).toBe(true);
            expect(restoredPinned.inPinnedLayer).toBe(true);
            expect(restoredPinned.inStageLayer).toBe(false);
            expect(Math.abs(restoredPinned.left - originalPinned.left)).toBeLessThan(2);
            expect(Math.abs(restoredPinned.top - originalPinned.top)).toBeLessThan(2);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 960, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    60_000,
  );
});
