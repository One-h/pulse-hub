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

describe('L3: GitHub Dev Watcher Issue Dependency Preview & Bilingual UI (Issue #189)', () => {
  browserIt(
    'renders issue dependency badges, ready/blocked KPI summary, and bilingual labels in gallery and canvas with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Ensure zh-CN locale and inspect Gallery entry
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(160);
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              return true;
            })()`);
            await sleep(160);
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-examples"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const galleryZhText = await page.evalJson<string>(
              `document.querySelector('[data-testid="widget-gallery"]')?.textContent ?? ''`,
            );
            expect(galleryZhText).toContain('GitHub 研发巡检');
            expect(galleryZhText).toContain('Issue 依赖与阻塞');

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-189-gallery-zh.png'),
              );
            }

            // Close settings modal
            await page.evalJson(`(() => {
              document.querySelector('.modal-card-settings .icon-btn')?.click();
              return true;
            })()`);
            await sleep(150);

            // 2. Install GitHub Dev Watcher from BottomDock add-card popover
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              return true;
            })()`);
            await sleep(180);

            await page.waitFor(
              `(() => {
                const row = document.querySelector('.add-card-popover [data-catalog-slug="github-dev-watcher"]');
                const btn = row?.querySelector('button');
                return Boolean(btn && !btn.disabled);
              })()`,
              10_000,
              50,
            );
            await page.evalJson(`(() => {
              const row = document.querySelector('.add-card-popover [data-catalog-slug="github-dev-watcher"]');
              row?.querySelector('button')?.click();
              return true;
            })()`);

            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]'))`,
              10_000,
              50,
            );

            // Close add-card popover and fit canvas to view
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await sleep(200);
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-fit-view-btn"]')?.click();
              return true;
            })()`);
            await sleep(250);

            // 3. Switch to Issues tab on GitHub Dev Watcher card and verify zh-CN dependency badges
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]');
              tabs[1]?.click();
              return true;
            })()`);
            await sleep(200);

            const zhCardText = await page.evalJson<string>(
              `document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"]')?.textContent ?? ''`,
            );
            expect(zhCardText).toContain('2 可派发 · 1 等依赖');
            expect(zhCardText).toContain('已解锁');
            expect(zhCardText).toContain('等 #162');

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-189-watcher-issues-zh.png'),
              );
            }

            // 4. Switch to en-US locale and verify bilingual rendering (zero CJK in watcher card)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(160);
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return true;
            })()`);
            await sleep(120);
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-en-US"]')?.click();
              return true;
            })()`);
            await sleep(180);
            await page.evalJson(`(() => {
              document.querySelector('.modal-card-settings .icon-btn')?.click();
              return true;
            })()`);
            await sleep(250);

            // Ensure Issues tab is active in en-US
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[data-widget-id="com.pulsehub.github-dev-watcher"] [role="tab"]');
              tabs[1]?.click();
              return true;
            })()`);
            await sleep(200);

            const enCardText = await page.evalJson<string>(
              `document.querySelector('[data-widget-id="com.pulsehub.github-dev-watcher"]')?.textContent ?? ''`,
            );
            expect(enCardText).toContain('2 ready · 1 blocked');
            expect(enCardText).toContain('Unblocked');
            expect(enCardText).toContain('Waits #162');
            expect(enCardText).not.toMatch(CJK_RE);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-189-watcher-issues-en.png'),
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
