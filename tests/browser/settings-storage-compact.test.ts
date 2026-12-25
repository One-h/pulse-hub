import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const FORBIDDEN_DEFAULT_JARGON = [
  /\bSQLite\b/i,
  /\bVACUUM\b/i,
  /\bWAL\b/i,
  /\bBLOB\b/i,
  /acp_timeline_items/i,
  /item_json/i,
  /\bcheckpoint\b/i,
];

async function capturePng(
  cdp: {
    send<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T>;
  },
  filePath: string,
): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
}

describe('L2/L3: Browser Settings Data & Storage Compact Flow (Issue #462)', () => {
  browserIt(
    'displays local storage usage without jargon, opens unclipped confirm modal, compacts and refreshes stats with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // Open Settings -> General & Appearance (zh-CN)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(220);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              section?.scrollIntoView({ block: 'end' });
              return true;
            })()`);
            await sleep(260);

            const zhBefore = await page.evalJson<{
              sectionText: string;
              reclaimableText: string;
              btnDisabled: boolean;
              hasDevMetrics: boolean;
            }>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              const pill = document.querySelector('[data-testid="storage-reclaimable-pill"]');
              const btn = document.querySelector('[data-testid="storage-compact-btn"]');
              return {
                sectionText: section?.textContent ?? '',
                reclaimableText: pill?.textContent ?? '',
                btnDisabled: btn ? btn.disabled : true,
                hasDevMetrics: Boolean(document.querySelector('[data-testid="storage-dev-metrics"]')),
              };
            })()`);

            expect(zhBefore.sectionText).toContain('数据与存储');
            expect(zhBefore.sectionText).toContain('44.0 MB');
            expect(zhBefore.reclaimableText).toContain('24.0 MB');
            expect(zhBefore.btnDisabled).toBe(false);
            expect(zhBefore.hasDevMetrics).toBe(false);
            for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
              expect(zhBefore.sectionText).not.toMatch(pattern);
            }

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-462-storage-dark.png'),
              );
            }

            // Switch to en-US briefly to confirm English copy & separator
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-en-US"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const enText = await page.evalJson<string>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              return section?.textContent ?? '';
            })()`);
            expect(enText).toContain('Data & Storage');
            expect(enText).toContain('Local history data: 44.0 MB');
            expect(enText).not.toContain('：');
            for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
              expect(enText).not.toMatch(pattern);
            }

            // Switch back to zh-CN and open the confirmation dialog
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              return true;
            })()`);
            await sleep(180);
            await page.evalJson(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              section?.scrollIntoView({ block: 'end' });
              document.querySelector('[data-testid="storage-compact-btn"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const confirmState = await page.evalJson<{
              visible: boolean;
              message: string;
              detail: string;
              settingsStillOpen: boolean;
              fullyInsideViewport: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="confirm-modal"]');
              const msg = document.querySelector('[data-testid="confirm-modal-message"]');
              const detail = document.querySelector('[data-testid="confirm-modal-detail"]');
              const rect = modal?.getBoundingClientRect();
              return {
                visible: Boolean(modal && rect && rect.width > 100 && rect.height > 80),
                message: msg?.textContent ?? '',
                detail: detail?.textContent ?? '',
                settingsStillOpen: Boolean(document.querySelector('.modal-card-settings')),
                fullyInsideViewport: Boolean(
                  rect &&
                    rect.left >= 0 &&
                    rect.top >= 0 &&
                    rect.right <= window.innerWidth &&
                    rect.bottom <= window.innerHeight,
                ),
              };
            })()`);

            expect(confirmState.visible).toBe(true);
            expect(confirmState.fullyInsideViewport).toBe(true);
            expect(confirmState.settingsStillOpen).toBe(true);
            expect(confirmState.message).toContain('仅精简超长工具原始输出，完整保留所有对话内容与卡片');
            expect(confirmState.detail).toContain('128');

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-462-confirm-dark.png'),
              );
            }

            // Confirm compaction and verify stats refresh + toast + button disabled
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
              return true;
            })()`);
            await sleep(260);

            const zhAfter = await page.evalJson<{
              sectionText: string;
              cleanPill: string;
              btnDisabled: boolean;
              toastText: string;
              confirmClosed: boolean;
            }>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              const pill = document.querySelector('[data-testid="storage-clean-pill"]');
              const btn = document.querySelector('[data-testid="storage-compact-btn"]');
              const toast = document.querySelector('.hud-toast');
              return {
                sectionText: section?.textContent ?? '',
                cleanPill: pill?.textContent ?? '',
                btnDisabled: btn ? btn.disabled : false,
                toastText: toast?.textContent ?? '',
                confirmClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              };
            })()`);

            expect(zhAfter.confirmClosed).toBe(true);
            expect(zhAfter.sectionText).toContain('18.0 MB');
            expect(zhAfter.cleanPill).toContain('暂无可清理');
            expect(zhAfter.btnDisabled).toBe(true);
            expect(zhAfter.toastText).toContain('26.0 MB');

            // Switch to light theme (paper/daylight) and capture light-mode screenshot
            if (captureEvidence) {
              await page.evalJson(`(() => {
                const themeBtns = Array.from(document.querySelectorAll('.theme-option'));
                const lightBtn = themeBtns.find((el) =>
                  (el.textContent ?? '').includes('Paper') || (el.textContent ?? '').includes('Light') || (el.textContent ?? '').includes('Dawn'),
                );
                if (lightBtn) lightBtn.click();
                const section = document.querySelector('[data-testid="settings-storage-section"]');
                section?.scrollIntoView({ block: 'end' });
                return Boolean(lightBtn);
              })()`);
              await sleep(260);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-462-storage-light.png'),
              );
            }
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
