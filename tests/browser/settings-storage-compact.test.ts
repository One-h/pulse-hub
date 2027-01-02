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
  /\brawOutput\b/i,
  /\brawInput\b/i,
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

describe('L2/L3: Browser Settings Two-Tier Storage Compact Flow (Issue #462 / #492)', () => {
  browserIt(
    'displays two-tier reclaimable estimates without jargon, confirms and executes both tiers, and refreshes stats with 0 console errors',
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
              deepReclaimableText: string;
              stdDisabled: boolean;
              deepDisabled: boolean;
              hasDevMetrics: boolean;
            }>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              const pill = document.querySelector('[data-testid="storage-reclaimable-pill"]');
              const deepPill = document.querySelector('[data-testid="storage-deep-reclaimable-pill"]');
              const btn = document.querySelector('[data-testid="storage-compact-btn"]');
              const deepBtn = document.querySelector('[data-testid="storage-deep-compact-btn"]');
              return {
                sectionText: section?.textContent ?? '',
                reclaimableText: pill?.textContent ?? '',
                deepReclaimableText: deepPill?.textContent ?? '',
                stdDisabled: btn ? btn.disabled : true,
                deepDisabled: deepBtn ? deepBtn.disabled : true,
                hasDevMetrics: Boolean(document.querySelector('[data-testid="storage-dev-metrics"]')),
              };
            })()`);

            expect(zhBefore.sectionText).toContain('数据与存储');
            expect(zhBefore.sectionText).toContain('147 MB');
            expect(zhBefore.reclaimableText).toContain('15.0 MB');
            expect(zhBefore.deepReclaimableText).toContain('96.0 MB');
            expect(zhBefore.stdDisabled).toBe(false);
            expect(zhBefore.deepDisabled).toBe(false);
            expect(zhBefore.hasDevMetrics).toBe(false);
            for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
              expect(zhBefore.sectionText).not.toMatch(pattern);
            }

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-492-storage-dark.png'),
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
            expect(enText).toContain('Local history data: 147 MB');
            expect(enText).toContain('Oversized outputs');
            expect(enText).toContain('Archived & old logs');
            expect(enText).not.toContain('：');
            for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
              expect(enText).not.toMatch(pattern);
            }

            // Switch back to zh-CN and capture light theme before compacting
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              return true;
            })()`);
            await sleep(180);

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
                path.join(process.cwd(), 'test-results/issue-492-storage-light.png'),
              );
              await page.evalJson(`(() => {
                const themeBtns = Array.from(document.querySelectorAll('.theme-option'));
                const darkBtn = themeBtns.find((el) =>
                  (el.textContent ?? '').includes('Obsidian') || (el.textContent ?? '').includes('Dark'),
                );
                if (darkBtn) darkBtn.click();
                const section = document.querySelector('[data-testid="settings-storage-section"]');
                section?.scrollIntoView({ block: 'end' });
                return Boolean(darkBtn);
              })()`);
              await sleep(220);
            }

            // Tier 1: open confirm modal and run oversized_only compact
            await page.evalJson(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              section?.scrollIntoView({ block: 'end' });
              document.querySelector('[data-testid="storage-compact-btn"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const confirmStd = await page.evalJson<{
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

            expect(confirmStd.visible).toBe(true);
            expect(confirmStd.fullyInsideViewport).toBe(true);
            expect(confirmStd.settingsStillOpen).toBe(true);
            expect(confirmStd.message).toContain('仅精简超长工具输出与重复内容');
            expect(confirmStd.detail).toContain('549');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
              return true;
            })()`);
            await sleep(260);

            const afterStd = await page.evalJson<{
              sectionText: string;
              stdCleanPill: string;
              deepPill: string;
              stdDisabled: boolean;
              deepDisabled: boolean;
            }>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              const pill = document.querySelector('[data-testid="storage-clean-pill"]');
              const deepPill = document.querySelector('[data-testid="storage-deep-reclaimable-pill"]');
              const btn = document.querySelector('[data-testid="storage-compact-btn"]');
              const deepBtn = document.querySelector('[data-testid="storage-deep-compact-btn"]');
              return {
                sectionText: section?.textContent ?? '',
                stdCleanPill: pill?.textContent ?? '',
                deepPill: deepPill?.textContent ?? '',
                stdDisabled: btn ? btn.disabled : false,
                deepDisabled: deepBtn ? deepBtn.disabled : true,
              };
            })()`);

            expect(afterStd.sectionText).toContain('127 MB');
            expect(afterStd.stdCleanPill).toContain('无超长工具输出');
            expect(afterStd.stdDisabled).toBe(true);
            expect(afterStd.deepPill).toContain('81.0 MB');
            expect(afterStd.deepDisabled).toBe(false);

            // Tier 2: open deep confirm modal, capture evidence, and execute deep_archived
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="storage-deep-compact-btn"]')?.click();
              return true;
            })()`);
            await sleep(220);

            const confirmDeep = await page.evalJson<{
              visible: boolean;
              message: string;
              detail: string;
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
                fullyInsideViewport: Boolean(
                  rect &&
                    rect.left >= 0 &&
                    rect.top >= 0 &&
                    rect.right <= window.innerWidth &&
                    rect.bottom <= window.innerHeight,
                ),
              };
            })()`);

            expect(confirmDeep.visible).toBe(true);
            expect(confirmDeep.fullyInsideViewport).toBe(true);
            expect(confirmDeep.message).toContain('7 天前');
            expect(confirmDeep.message).toContain('完整保留全部对话与产物链接');
            expect(confirmDeep.detail).toContain('18649');

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-492-deep-confirm-dark.png'),
              );
            }

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
              return true;
            })()`);
            await sleep(260);

            const afterDeep = await page.evalJson<{
              sectionText: string;
              allCleanPill: string;
              deepCleanPill: string;
              stdDisabled: boolean;
              deepDisabled: boolean;
              toastText: string;
              confirmClosed: boolean;
            }>(`(() => {
              const section = document.querySelector('[data-testid="settings-storage-section"]');
              const allPill = document.querySelector('[data-testid="storage-all-clean-pill"]');
              const deepPill = document.querySelector('[data-testid="storage-deep-clean-pill"]');
              const btn = document.querySelector('[data-testid="storage-compact-btn"]');
              const deepBtn = document.querySelector('[data-testid="storage-deep-compact-btn"]');
              const toast = document.querySelector('.hud-toast');
              return {
                sectionText: section?.textContent ?? '',
                allCleanPill: allPill?.textContent ?? '',
                deepCleanPill: deepPill?.textContent ?? '',
                stdDisabled: btn ? btn.disabled : false,
                deepDisabled: deepBtn ? deepBtn.disabled : false,
                toastText: toast?.textContent ?? '',
                confirmClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              };
            })()`);

            expect(afterDeep.confirmClosed).toBe(true);
            expect(afterDeep.sectionText).toContain('46.0 MB');
            expect(afterDeep.allCleanPill).toContain('暂无可清理');
            expect(afterDeep.deepCleanPill).toContain('暂无待精简');
            expect(afterDeep.stdDisabled).toBe(true);
            expect(afterDeep.deepDisabled).toBe(true);
            expect(afterDeep.toastText).toContain('81.0 MB');
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
