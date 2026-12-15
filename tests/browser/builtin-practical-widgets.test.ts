import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const CJK_RE = /[\u4e00-\u9fff]/;

async function capturePng(
  cdp: { send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> },
  filePath: string,
): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
}

describe('L3: Built-in Practical Widget Library & Scenario Grouping Browser E2E (Issue #162)', () => {
  browserIt(
    'displays scenario-grouped gallery and dock catalog across en-US and zh-CN, filters categories, and renders new practical widgets with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Open Settings -> Appearance and verify explicit en-US locale first (matches Ubuntu CI Chrome)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(180);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-en-US"]')?.click();
              return true;
            })()`);
            await sleep(180);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-examples"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const galleryEnCheck = await page.evalJson<{
              sections: string[];
              cardCount: number;
              hasJargon: boolean;
              text: string;
            }>(`(() => {
              const root = document.querySelector('[data-testid="widget-gallery"]');
              const sections = Array.from(root?.querySelectorAll('[data-gallery-category-section]') ?? []).map(
                (el) => el.getAttribute('data-gallery-category-section') || '',
              );
              const cards = root?.querySelectorAll('.gallery-card') ?? [];
              const text = root?.textContent ?? '';
              const hasJargon = ['local_command', 'http_poll', 'html-sandbox', 'canvas-worker', 'com.pulsehub.'].some((j) =>
                text.includes(j),
              );
              return { sections, cardCount: cards.length, hasJargon, text };
            })()`);

            expect(galleryEnCheck.sections).toEqual(['dev', 'monitoring', 'productivity']);
            expect(galleryEnCheck.cardCount).toBe(19);
            expect(galleryEnCheck.hasJargon).toBe(false);
            expect(galleryEnCheck.text).not.toMatch(CJK_RE);

            // Switch live to zh-CN and verify grouped gallery renders cleanly with zero jargon
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return true;
            })()`);
            await sleep(150);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              return true;
            })()`);
            await sleep(180);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-examples"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const galleryZhCheck = await page.evalJson<{
              sections: string[];
              cardCount: number;
              hasJargon: boolean;
            }>(`(() => {
              const root = document.querySelector('[data-testid="widget-gallery"]');
              const sections = Array.from(root?.querySelectorAll('[data-gallery-category-section]') ?? []).map(
                (el) => el.getAttribute('data-gallery-category-section') || '',
              );
              const cards = root?.querySelectorAll('.gallery-card') ?? [];
              const text = root?.textContent ?? '';
              const hasJargon = ['local_command', 'http_poll', 'html-sandbox', 'canvas-worker', 'com.pulsehub.'].some((j) =>
                text.includes(j),
              );
              return { sections, cardCount: cards.length, hasJargon };
            })()`);

            expect(galleryZhCheck.sections).toEqual(['dev', 'monitoring', 'productivity']);
            expect(galleryZhCheck.cardCount).toBe(19);
            expect(galleryZhCheck.hasJargon).toBe(false);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-162-gallery-grouped.png'),
              );
            }

            // Test clicking monitoring category filter chip via locale-independent attribute
            await page.evalJson(`(() => {
              document.querySelector('[data-gallery-category-filter="monitoring"]')?.click();
              return true;
            })()`);
            await sleep(120);
            const filteredSections = await page.evalJson<string[]>(
              `Array.from(document.querySelectorAll('[data-gallery-category-section]')).map((el) => el.getAttribute('data-gallery-category-section') || '')`,
            );
            expect(filteredSections).toEqual(['monitoring']);

            // Switch back to en-US before testing BottomDock installation so we prove locale-independence end-to-end
            if (!captureEvidence) {
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
                return true;
              })()`);
              await sleep(120);
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="locale-option-en-US"]')?.click();
                return true;
              })()`);
              await sleep(150);
            }

            // Close Settings modal
            await page.evalJson(`(() => {
              document.querySelector('.modal-card-settings .icon-btn')?.click();
              return true;
            })()`);
            await sleep(150);

            // 2. Open BottomDock "+ Add Card" and verify 3 scenario groups
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const dockGroups = await page.evalJson<string[]>(
              `Array.from(document.querySelectorAll('[data-dock-category-group]')).map((el) => el.getAttribute('data-dock-category-group') || '')`,
            );
            expect(dockGroups).toEqual(['dev', 'monitoring', 'productivity']);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-162-dock-grouped.png'),
              );
            }

            // 3. Install representative new practical widgets using locale-independent data-catalog-slug selectors
            const slugsToInstall = [
              'dev-ports',
              'github-dev-watcher',
              'disk-power',
              'endpoint-uptime',
              'action-deck',
              'world-clock',
            ];
            for (const slug of slugsToInstall) {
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
              expect(clicked, `failed to install widget slug ${slug}`).toBe(true);
              await page.waitFor(
                `Boolean(document.querySelector('[data-widget-id="com.pulsehub.' + ${JSON.stringify(slug)} + '"]'))`,
                10_000,
                50,
              );
            }

            // Close add-card popover and fit-to-view so every new card is cleanly visible
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(300);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-fit-view-btn"]')?.click();
              return true;
            })()`);

            // Wait for all 6 newly installed widget cards (workers, SVG, and iframe) to finish initial render on slower CI runners
            try {
              await page.waitFor(
                `Boolean(
                  document.querySelector('[data-widget-id="com.pulsehub.dev-ports"] .schema-table') &&
                  document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]') &&
                  document.querySelector('[data-widget-id="com.pulsehub.disk-power"] svg') &&
                  document.querySelector('[data-widget-id="com.pulsehub.endpoint-uptime"] .schema-sparkline-block') &&
                  document.querySelector('[data-widget-id="com.pulsehub.action-deck"] iframe') &&
                  document.querySelector('[data-widget-id="com.pulsehub.world-clock"] .schema-table')
                )`,
                10_000,
                100,
              );
            } catch {
              // Fall through to structured assertion below so failures clearly report which widget(s) did not render.
            }

            const renderedCheck = await page.evalJson<{
              hasPorts: boolean;
              hasGithub: boolean;
              hasDiskSvg: boolean;
              hasUptime: boolean;
              hasActionDeckIframe: boolean;
              hasWorldClock: boolean;
            }>(`(() => ({
              hasPorts: Boolean(document.querySelector('[data-widget-id="com.pulsehub.dev-ports"] .schema-table')),
              hasGithub: Boolean(document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]')),
              hasDiskSvg: Boolean(document.querySelector('[data-widget-id="com.pulsehub.disk-power"] svg')),
              hasUptime: Boolean(document.querySelector('[data-widget-id="com.pulsehub.endpoint-uptime"] .schema-sparkline-block')),
              hasActionDeckIframe: Boolean(document.querySelector('[data-widget-id="com.pulsehub.action-deck"] iframe')),
              hasWorldClock: Boolean(document.querySelector('[data-widget-id="com.pulsehub.world-clock"] .schema-table')),
            }))()`);

            expect(renderedCheck).toEqual({
              hasPorts: true,
              hasGithub: true,
              hasDiskSvg: true,
              hasUptime: true,
              hasActionDeckIframe: true,
              hasWorldClock: true,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-162-practical-widgets-canvas.png'),
              );
            }

            expect(page.errors).toEqual([]);
          },
          // Keep fit-view scale above the 0.55 semantic-zoom detail threshold for all 8 stacked cards
          { viewport: { width: 1440, height: 1150, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
