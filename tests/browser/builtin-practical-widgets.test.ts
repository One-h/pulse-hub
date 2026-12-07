import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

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
    'displays scenario-grouped gallery and dock catalog, filters categories, and renders new practical widgets with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // Ensure zh-CN locale for consistent Chinese UI verification
            await page.evalJson(`(() => {
              localStorage.setItem('pulse-hub:locale', 'zh-CN');
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 800 });

            // 1. Open Settings -> WidgetGallery and verify 3 scenario groups + filter chips
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(180);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-examples"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const galleryCheck = await page.evalJson<{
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

            expect(galleryCheck.sections).toEqual(['dev', 'monitoring', 'productivity']);
            expect(galleryCheck.cardCount).toBe(18);
            expect(galleryCheck.hasJargon).toBe(false);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-162-gallery-grouped.png'),
              );
            }

            // Test clicking "监控与告警" filter chip
            await page.evalJson(`(() => {
              document.querySelector('[data-gallery-category-filter="monitoring"]')?.click();
              return true;
            })()`);
            await sleep(120);
            const filteredSections = await page.evalJson<string[]>(
              `Array.from(document.querySelectorAll('[data-gallery-category-section]')).map((el) => el.getAttribute('data-gallery-category-section') || '')`,
            );
            expect(filteredSections).toEqual(['monitoring']);

            // Close Settings modal
            await page.evalJson(`(() => {
              document.querySelector('.modal-card-settings .icon-btn')?.click();
              return true;
            })()`);
            await sleep(150);

            // 2. Open BottomDock "+ 添加卡片" and verify 3 scenario groups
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

            // 3. Install representative new practical widgets across all 3 categories & renderers
            const widgetsToInstall = [
              '本机端口监听',
              'GitHub 研发巡检',
              '磁盘与电池',
              '接口存活监控',
              '快捷指令台',
              '多时区与倒计时',
            ];
            for (const title of widgetsToInstall) {
              const clicked = await page.evalJson<boolean>(`(() => {
                const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
                const btn = rows.find((el) => el.textContent?.includes(${JSON.stringify(title)}))?.querySelector('button');
                if (!btn) return false;
                btn.click();
                return true;
              })()`);
              expect(clicked, `failed to install ${title}`).toBe(true);
              await sleep(160);
            }

            // Close add-card popover and auto-layout + fit-to-view so every new card is cleanly visible
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(300);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-fit-view-btn"]')?.click();
              return true;
            })()`);
            await sleep(350);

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
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 2 } },
        );
      });
    },
    60_000,
  );
});
