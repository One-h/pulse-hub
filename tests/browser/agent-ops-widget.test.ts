import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const FORBIDDEN_DEFAULT_JARGON = [
  'hub_analytics',
  'acp_routing_history',
  'hitl_ask_requests',
  'com.pulsehub.',
  'SQLite',
  '0 FPS',
];

async function capturePng(
  cdp: { send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> },
  filePath: string,
): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
}

describe('L3: Agent Ops Review Built-in Widget Browser E2E (Issue #295)', () => {
  browserIt(
    'discovers com.pulsehub.agent-ops in catalog, renders KPI/charts/tabs, switches time window config, and stays jargon-free with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Verify catalog auto-discovery in BottomDock "+ Add Card" popover (locale-independent)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('.add-card-popover [data-catalog-slug="agent-ops"]'))`,
              10_000,
              50,
            );

            const catalogRowCheck = await page.evalJson<{
              found: boolean;
              hasJargon: boolean;
              text: string;
            }>(`(() => {
              const row = document.querySelector('.add-card-popover [data-catalog-slug="agent-ops"]');
              const text = row?.textContent ?? '';
              const forbidden = ${JSON.stringify(FORBIDDEN_DEFAULT_JARGON)};
              return {
                found: Boolean(row),
                hasJargon: forbidden.some((j) => text.includes(j)),
                text,
              };
            })()`);
            expect(catalogRowCheck.found).toBe(true);
            expect(catalogRowCheck.hasJargon).toBe(false);

            // 2. Install com.pulsehub.agent-ops onto canvas
            const installedClick = await page.evalJson<boolean>(`(() => {
              const row = document.querySelector('.add-card-popover [data-catalog-slug="agent-ops"]');
              const btn = row?.querySelector('button');
              if (!btn || btn.disabled) return false;
              btn.click();
              return true;
            })()`);
            expect(installedClick).toBe(true);

            await page.waitFor(
              `Boolean(
                document.querySelector('[data-widget-id="com.pulsehub.agent-ops"] .schema-kpi-block') &&
                document.querySelector('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]')
              )`,
              10_000,
              50,
            );

            // Close add-card popover
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(220);

            // 3. Verify Overview tab renders 4 KPIs, Callout, Sparkline, BarChart, and 4 Tabs with zero jargon
            const overviewState = await page.evalJson<{
              kpiCount: number;
              tabCount: number;
              hasCallout: boolean;
              hasSparkline: boolean;
              hasBarChart: boolean;
              hasJargon: boolean;
              hasNaN: boolean;
              text: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.agent-ops"]');
              const text = card?.textContent ?? '';
              const forbidden = ${JSON.stringify(FORBIDDEN_DEFAULT_JARGON)};
              return {
                kpiCount: card?.querySelectorAll('.schema-kpi-block').length ?? 0,
                tabCount: card?.querySelectorAll('[role="tab"]').length ?? 0,
                hasCallout: Boolean(card?.querySelector('[data-testid="schema-callout"]')),
                hasSparkline: Boolean(card?.querySelector('.schema-sparkline-block')),
                hasBarChart: Boolean(card?.querySelector('.schema-bar-chart-block')),
                hasJargon: forbidden.some((j) => text.includes(j)),
                hasNaN: text.includes('NaN'),
                text,
              };
            })()`);

            expect(overviewState.kpiCount).toBe(4);
            expect(overviewState.tabCount).toBe(4);
            expect(overviewState.hasCallout).toBe(true);
            expect(overviewState.hasSparkline).toBe(true);
            expect(overviewState.hasBarChart).toBe(true);
            expect(overviewState.hasJargon).toBe(false);
            expect(overviewState.hasNaN).toBe(false);
            expect(overviewState.text).toContain('118');

            // 4. Switch across all 4 tabs and verify each tab's visualizations
            // Tab 2: Engines (bar_chart + table)
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
              tabs[1]?.click();
              return true;
            })()`);
            await sleep(160);

            const enginesCheck = await page.evalJson<{
              hasBarChart: boolean;
              hasTable: boolean;
              text: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.agent-ops"]');
              return {
                hasBarChart: Boolean(card?.querySelector('.schema-bar-chart-block')),
                hasTable: Boolean(card?.querySelector('.schema-table')),
                text: card?.textContent ?? '',
              };
            })()`);
            expect(enginesCheck.hasBarChart).toBe(true);
            expect(enginesCheck.hasTable).toBe(true);
            expect(enginesCheck.text).toContain('Claude Code');
            expect(enginesCheck.text).toContain('Codex');

            // Tab 3: Routing & Approvals (progress bars + table)
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
              tabs[2]?.click();
              return true;
            })()`);
            await sleep(160);

            const routingCheck = await page.evalJson<{
              progressCount: number;
              hasTable: boolean;
              hasJargon: boolean;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.agent-ops"]');
              const text = card?.textContent ?? '';
              const forbidden = ${JSON.stringify(FORBIDDEN_DEFAULT_JARGON)};
              return {
                progressCount: card?.querySelectorAll('.schema-progress-block').length ?? 0,
                hasTable: Boolean(card?.querySelector('.schema-table')),
                hasJargon: forbidden.some((j) => text.includes(j)),
              };
            })()`);
            expect(routingCheck.progressCount).toBe(2);
            expect(routingCheck.hasTable).toBe(true);
            expect(routingCheck.hasJargon).toBe(false);

            // Tab 4: Tool Hotspots (bar_chart + table)
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
              tabs[3]?.click();
              return true;
            })()`);
            await sleep(160);

            const toolsCheck = await page.evalJson<{
              hasBarChart: boolean;
              hasTable: boolean;
              text: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.agent-ops"]');
              return {
                hasBarChart: Boolean(card?.querySelector('.schema-bar-chart-block')),
                hasTable: Boolean(card?.querySelector('.schema-table')),
                text: card?.textContent ?? '',
              };
            })()`);
            expect(toolsCheck.hasBarChart).toBe(true);
            expect(toolsCheck.hasTable).toBe(true);
            expect(toolsCheck.text).toContain('read_file');
            expect(toolsCheck.text).toContain('Bash');

            // 5. Switch back to Overview and test changing time window config (7d -> 24h)
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
              tabs[0]?.click();
              return true;
            })()`);
            await sleep(120);

            await page.evalJson(`(() => {
              document.querySelector('[data-widget-config-btn="com.pulsehub.agent-ops"]')?.click();
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('.widget-config-modal #cfg-windowRange'))`,
              5_000,
              50,
            );

            await page.evalJson(`(() => {
              const sel = document.querySelector('.widget-config-modal #cfg-windowRange');
              if (!sel) return false;
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
              setter?.call(sel, '24h');
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            })()`);
            await sleep(100);

            await page.evalJson(`(() => {
              document.querySelector('.widget-config-modal button[type="submit"]')?.click();
              return true;
            })()`);

            await page.waitFor(
              `(() => {
                const text = document.querySelector('[data-widget-id="com.pulsehub.agent-ops"]')?.textContent ?? '';
                return text.includes('28') && (text.includes('24 hours') || text.includes('24 小时'));
              })()`,
              8_000,
              60,
            );

            // Optional evidence screenshots in Dark (obsidian) and Light (paper) themes across zh-CN tabs
            if (captureEvidence) {
              // Restore 7d window for richest screenshot dataset & switch locale to zh-CN
              await page.evalJson(`(() => {
                document.querySelector('[data-widget-config-btn="com.pulsehub.agent-ops"]')?.click();
                return true;
              })()`);
              await sleep(180);
              await page.evalJson(`(() => {
                const sel = document.querySelector('.widget-config-modal #cfg-windowRange');
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
                setter?.call(sel, '7d');
                sel?.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              })()`);
              await sleep(80);
              await page.evalJson(`(() => {
                document.querySelector('.widget-config-modal button[type="submit"]')?.click();
                return true;
              })()`);
              await sleep(300);

              // Switch locale to zh-CN & ensure Obsidian dark theme
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
                return true;
              })()`);
              await sleep(180);
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
                return true;
              })()`);
              await sleep(180);
              await page.evalJson(`(() => {
                document.querySelector('.modal-card-settings .icon-btn')?.click();
                return true;
              })()`);
              await sleep(260);

              // Collapse minimap if open so card bottom-right is unobstructed in PR screenshots
              await page.evalJson(`(() => {
                document.querySelector('.canvas-minimap button')?.click();
                return true;
              })()`);
              await sleep(140);

              // Fit view so card is well framed
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="canvas-fit-view-btn"]')?.click();
                return true;
              })()`);
              await sleep(300);

              // Dark theme - Overview tab
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-dark-overview.png'),
              );

              // Dark theme - Engines tab
              await page.evalJson(`(() => {
                const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
                tabs[1]?.click();
                return true;
              })()`);
              await sleep(220);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-dark-engines.png'),
              );

              // Dark theme - Routing & Approvals tab
              await page.evalJson(`(() => {
                const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
                tabs[2]?.click();
                return true;
              })()`);
              await sleep(220);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-dark-routing.png'),
              );

              // Dark theme - Tools tab
              await page.evalJson(`(() => {
                const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
                tabs[3]?.click();
                return true;
              })()`);
              await sleep(220);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-dark-tools.png'),
              );

              // Switch to Light theme (Paper = 2nd theme option)
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
                return true;
              })()`);
              await sleep(180);
              await page.evalJson(`(() => {
                const opts = document.querySelectorAll('.theme-option');
                opts[1]?.click();
                return true;
              })()`);
              await sleep(220);
              await page.evalJson(`(() => {
                document.querySelector('.modal-card-settings .icon-btn')?.click();
                return true;
              })()`);
              await sleep(260);

              // Light theme - Overview tab
              await page.evalJson(`(() => {
                const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
                tabs[0]?.click();
                return true;
              })()`);
              await sleep(220);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-light-overview.png'),
              );

              // Light theme - Routing & Approvals tab
              await page.evalJson(`(() => {
                const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.agent-ops"] [role="tab"]');
                tabs[2]?.click();
                return true;
              })()`);
              await sleep(220);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-295-light-routing.png'),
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
