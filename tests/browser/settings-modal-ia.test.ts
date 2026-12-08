import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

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

describe('L2/L3: Browser Settings Modal Wide Split-Pane Layout, IA & Narrow Fallback (Issue #209)', () => {
  browserIt(
    'renders wide split-pane with 4 grouped vertical tabs, keyboard nav, relocated controls, notification sub-views, and clean narrow fallback with 0 console errors',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Open Settings modal at wide desktop viewport (1440x900) and switch to zh-CN for consistent visual capture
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

            const wideMetrics = await page.evalJson<{
              modalW: number;
              modalH: number;
              sidebarW: number;
              bodyW: number;
              sidebarLeftOfBody: boolean;
              tablistOrientation: string | null;
              groupCount: number;
              tabIds: string[];
              hasPageHeader: boolean;
              noHorizontalOverflow: boolean;
              appearanceHasDevToggle: boolean;
              appearanceHasCloseToTray: boolean;
            }>(`(() => {
              const modal = document.querySelector('.modal-card-settings');
              const sidebar = document.querySelector('.settings-tabs');
              const body = document.querySelector('.settings-body');
              const modalRect = modal.getBoundingClientRect();
              const sideRect = sidebar.getBoundingClientRect();
              const bodyRect = body.getBoundingClientRect();
              const tabs = Array.from(document.querySelectorAll('.settings-tab-btn'));
              return {
                modalW: Math.round(modalRect.width),
                modalH: Math.round(modalRect.height),
                sidebarW: Math.round(sideRect.width),
                bodyW: Math.round(bodyRect.width),
                sidebarLeftOfBody: sideRect.right <= bodyRect.left + 2,
                tablistOrientation: sidebar.getAttribute('aria-orientation'),
                groupCount: document.querySelectorAll('.settings-nav-group').length,
                tabIds: tabs.map((el) => el.getAttribute('data-testid') || ''),
                hasPageHeader: Boolean(document.querySelector('[data-testid="settings-page-header"]')),
                noHorizontalOverflow:
                  modal.scrollWidth <= modal.clientWidth + 1 &&
                  body.scrollWidth <= body.clientWidth + 1,
                appearanceHasDevToggle: Boolean(document.querySelector('[data-testid="developer-mode-toggle"]')),
                appearanceHasCloseToTray: Boolean(document.querySelector('[data-testid="desktop-close-to-tray-toggle"]')),
              };
            })()`);

            expect(wideMetrics.modalW).toBeGreaterThanOrEqual(1020);
            expect(wideMetrics.modalW).toBeLessThanOrEqual(1050);
            expect(wideMetrics.modalH).toBeGreaterThanOrEqual(740);
            expect(wideMetrics.modalH).toBeLessThanOrEqual(775);
            expect(wideMetrics.sidebarW).toBeGreaterThanOrEqual(210);
            expect(wideMetrics.sidebarW).toBeLessThanOrEqual(226);
            expect(wideMetrics.sidebarLeftOfBody).toBe(true);
            expect(wideMetrics.tablistOrientation).toBe('vertical');
            expect(wideMetrics.groupCount).toBe(4);
            expect(wideMetrics.tabIds).toEqual([
              'settings-tab-appearance',
              'settings-tab-desktop',
              'settings-tab-agent',
              'settings-tab-notifications',
              'settings-tab-examples',
              'settings-tab-extensions',
              'settings-tab-updates',
              'settings-tab-debug',
            ]);
            expect(wideMetrics.hasPageHeader).toBe(true);
            expect(wideMetrics.noHorizontalOverflow).toBe(true);
            expect(wideMetrics.appearanceHasDevToggle).toBe(false);
            expect(wideMetrics.appearanceHasCloseToTray).toBe(false);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-wide-appearance.png'),
              );
            }

            // 2. Verify keyboard navigation on vertical tablist (ArrowDown -> desktop, End -> debug, Home -> appearance)
            const kbNav = await page.evalJson<{
              afterArrowDown: string | null;
              afterEnd: string | null;
              afterHome: string | null;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const activeTab = () =>
                document.querySelector('.settings-tab-btn[aria-selected="true"]')?.getAttribute('data-testid') ?? null;
              const first = document.querySelector('[data-testid="settings-tab-appearance"]');
              first.focus();
              first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
              await delay(80);
              const afterArrowDown = activeTab();
              const second = document.querySelector('[data-testid="settings-tab-desktop"]');
              second.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
              await delay(80);
              const afterEnd = activeTab();
              const last = document.querySelector('[data-testid="settings-tab-debug"]');
              last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
              await delay(80);
              const afterHome = activeTab();
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
              return { afterArrowDown, afterEnd, afterHome };
            })()`);
            expect(kbNav.afterArrowDown).toBe('settings-tab-desktop');
            expect(kbNav.afterEnd).toBe('settings-tab-debug');
            expect(kbNav.afterHome).toBe('settings-tab-appearance');

            // 3. Desktop tab: verify Close to Tray, Always on Top, Frameless Glass & 2-col Edge grid, no Updater
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-desktop"]')?.click();
              return true;
            })()`);
            await sleep(160);

            const desktopCheck = await page.evalJson<{
              hasCloseToTray: boolean;
              hasAlwaysOnTop: boolean;
              hasFramelessGlass: boolean;
              hasUpdater: boolean;
              edgeCols: number;
            }>(`(() => {
              const grid = document.querySelector('.edge-summon-grid');
              const cols = grid
                ? window.getComputedStyle(grid).gridTemplateColumns.trim().split(/\\s+/).length
                : 0;
              return {
                hasCloseToTray: Boolean(document.querySelector('[data-testid="desktop-close-to-tray-toggle"]')),
                hasAlwaysOnTop: Boolean(document.querySelector('[data-testid="desktop-always-on-top-toggle"]')),
                hasFramelessGlass: Boolean(document.querySelector('[data-testid="desktop-frameless-glass-toggle"]')),
                hasUpdater: Boolean(document.querySelector('[data-testid="settings-updater-section"]')),
                edgeCols: cols,
              };
            })()`);
            expect(desktopCheck).toEqual({
              hasCloseToTray: true,
              hasAlwaysOnTop: true,
              hasFramelessGlass: true,
              hasUpdater: false,
              edgeCols: 2,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-wide-desktop.png'),
              );
            }

            // 4. Notifications tab: default System view + Rules sub-view
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const notifSystem = await page.evalJson<{
              subview: string | null;
              hasOsPanel: boolean;
              hasMute: boolean;
              hasRulesSection: boolean;
            }>(`(() => ({
              subview: document.querySelector('[data-testid="notifications-settings-tab"]')?.getAttribute('data-notif-subview') ?? null,
              hasOsPanel: Boolean(document.querySelector('[data-testid="notif-os-panel"]')),
              hasMute: Boolean(document.querySelector('[data-testid="notif-global-mute-switch"]')),
              hasRulesSection: Boolean(document.querySelector('[data-testid="notif-rules-section"]')),
            }))()`);
            expect(notifSystem).toEqual({
              subview: 'system',
              hasOsPanel: true,
              hasMute: true,
              hasRulesSection: false,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-notifications-system.png'),
              );
            }

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-subtab-rules"]')?.click();
              return true;
            })()`);
            await sleep(160);

            const notifRules = await page.evalJson<{
              subview: string | null;
              hasRulesSection: boolean;
              hasNewRuleBtn: boolean;
            }>(`(() => ({
              subview: document.querySelector('[data-testid="notifications-settings-tab"]')?.getAttribute('data-notif-subview') ?? null,
              hasRulesSection: Boolean(document.querySelector('[data-testid="notif-rules-section"]')),
              hasNewRuleBtn: Boolean(document.querySelector('[data-testid="notif-new-rule-btn"]')),
            }))()`);
            expect(notifRules).toEqual({
              subview: 'rules',
              hasRulesSection: true,
              hasNewRuleBtn: true,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-notifications-rules.png'),
              );
            }

            // 5. Widget Gallery tab: wide multi-column layout (>= 3 columns at 1440px)
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-examples"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const galleryCols = await page.evalJson<number>(`(() => {
              const grid = document.querySelector('.gallery-grid');
              return grid
                ? window.getComputedStyle(grid).gridTemplateColumns.trim().split(/\\s+/).length
                : 0;
            })()`);
            expect(galleryCols).toBeGreaterThanOrEqual(3);

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-wide-gallery.png'),
              );
            }

            // 6. Dedicated Updates tab: About Pulse Hub + Version & Updates
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-updates"]')?.click();
              return true;
            })()`);
            await sleep(160);

            const updatesCheck = await page.evalJson<{
              hasAbout: boolean;
              hasUpdaterSection: boolean;
              hasVersionChip: boolean;
              hasStartupToggle: boolean;
            }>(`(() => ({
              hasAbout: Boolean(document.querySelector('[data-testid="settings-about-card"]')),
              hasUpdaterSection: Boolean(document.querySelector('[data-testid="settings-updater-section"]')),
              hasVersionChip: Boolean(document.querySelector('[data-testid="settings-updater-current-version"]')),
              hasStartupToggle: Boolean(document.querySelector('[data-testid="settings-check-updates-toggle"]')),
            }))()`);
            expect(updatesCheck).toEqual({
              hasAbout: true,
              hasUpdaterSection: true,
              hasVersionChip: true,
              hasStartupToggle: true,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-updates.png'),
              );
            }

            // 7. Debug / Developer & Local Service tab: toggle Developer Mode on to reveal HTML Sandbox Pool & Token Inspector
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-debug"]')?.click();
              return true;
            })()`);
            await sleep(160);

            const debugBefore = await page.evalJson<{
              hasDevToggle: boolean;
              hasSandbox: boolean;
              hasTokens: boolean;
            }>(`(() => ({
              hasDevToggle: Boolean(document.querySelector('[data-testid="developer-mode-toggle"]')),
              hasSandbox: Boolean(document.querySelector('[data-testid="dev-sandbox-pool-setting"]')),
              hasTokens: Boolean(document.querySelector('[data-testid="dev-token-inspector"]')),
            }))()`);
            expect(debugBefore).toEqual({
              hasDevToggle: true,
              hasSandbox: false,
              hasTokens: false,
            });

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="developer-mode-toggle"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const debugAfter = await page.evalJson<{
              hasSandbox: boolean;
              hasTokens: boolean;
            }>(`(() => ({
              hasSandbox: Boolean(document.querySelector('[data-testid="dev-sandbox-pool-setting"]')),
              hasTokens: Boolean(document.querySelector('[data-testid="dev-token-inspector"]')),
            }))()`);
            expect(debugAfter).toEqual({ hasSandbox: true, hasTokens: true });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-developer-debug.png'),
              );
            }

            // Turn developer mode back off cleanly
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="developer-mode-toggle"]')?.click();
              document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
              return true;
            })()`);
            await sleep(160);

            // 8. Narrow viewport fallback (< 760px): stacked layout with zero horizontal overflow
            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 640,
              height: 800,
              deviceScaleFactor: 2,
              mobile: false,
            });
            await sleep(220);

            const narrowCheck = await page.evalJson<{
              shellDir: string;
              modalFitsViewport: boolean;
              noBodyOverflow: boolean;
              tabsAboveBody: boolean;
            }>(`(() => {
              const modal = document.querySelector('.modal-card-settings');
              const shell = document.querySelector('.settings-shell');
              const sidebar = document.querySelector('.settings-tabs');
              const body = document.querySelector('.settings-body');
              const modalRect = modal.getBoundingClientRect();
              const sideRect = sidebar.getBoundingClientRect();
              const bodyRect = body.getBoundingClientRect();
              return {
                shellDir: window.getComputedStyle(shell).flexDirection,
                modalFitsViewport: modalRect.width <= window.innerWidth && modalRect.right <= window.innerWidth + 1,
                noBodyOverflow: body.scrollWidth <= body.clientWidth + 1,
                tabsAboveBody: sideRect.bottom <= bodyRect.top + 2,
              };
            })()`);

            expect(narrowCheck).toEqual({
              shellDir: 'column',
              modalFitsViewport: true,
              noBodyOverflow: true,
              tabsAboveBody: true,
            });

            if (captureEvidence) {
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-209-narrow-fallback.png'),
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
