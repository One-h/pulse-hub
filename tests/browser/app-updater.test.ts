import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Browser In-App Updater Pill, Modal, Progress, ACP Guard & Settings Flow (Issue #153)', () => {
  browserIt(
    'displays restrained HUD pill, renders release notes & progress, protects active AI sessions on restart, and persists skip/settings',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          const result = await page.evalJson<{
            pillHiddenInitially: boolean;
            pillVisibleAfterAvailable: boolean;
            pillText: string;
            modalOpenedWithNotes: boolean;
            progressVisibleAfterUpdateClick: boolean;
            progressStatsText: string;
            activeWarningVisible: boolean;
            activeWarningText: string;
            confirmBoxAppearsOnFirstRestartClick: boolean;
            pillHiddenAfterSkip: boolean;
            settingsVersionVisible: boolean;
            settingsSkippedRowVisible: boolean;
            pillRestoredAfterClearSkip: boolean;
            startupToggleFlipped: boolean;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const emitPreview = (detail) => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-update-state', { detail }));
            };

            const pillHiddenInitially = !document.querySelector('[data-testid="hud-update-pill"]');

            // 1. Inject available release (must NOT auto-open blocking modal!)
            emitPreview({
              state: {
                currentVersion: '0.1.1',
                status: 'available',
                updaterConfigured: true,
                availableRelease: {
                  version: '0.2.0',
                  notes: '### 新功能\\n- 支持应用内一键更新\\n- 重启前保护正在运行的 AI 会话',
                  pubDate: '2026-12-07T08:00:00Z',
                  releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
                  canInAppInstall: true,
                },
                progress: null,
                error: null,
              },
              openModal: false,
            });
            await delay(150);

            const pill = document.querySelector('[data-testid="hud-update-pill"]');
            const pillVisibleAfterAvailable = Boolean(pill) && !document.querySelector('[data-testid="app-update-modal"]');
            const pillText = pill?.textContent?.trim() ?? '';

            // 2. Click HUD pill -> opens modal with Markdown release notes
            pill?.click();
            await delay(150);
            const notesEl = document.querySelector('[data-testid="app-update-release-notes"]');
            const modalOpenedWithNotes = Boolean(
              document.querySelector('[data-testid="app-update-modal"]') &&
                notesEl?.textContent?.includes('支持应用内一键更新'),
            );

            // 3. Click "立即更新" -> transitions to downloading with progress bar
            document.querySelector('[data-testid="app-update-now-btn"]')?.click();
            await delay(150);
            const progressCard = document.querySelector('[data-testid="app-update-progress-card"]');
            const progressStatsText =
              document.querySelector('[data-testid="app-update-progress-stats"]')?.textContent?.trim() ?? '';
            const progressVisibleAfterUpdateClick = Boolean(progressCard && progressStatsText.includes('64%'));

            // 4. Transition to ready_to_restart with 2 active ACP sessions -> must warn & double-confirm
            emitPreview({
              state: {
                status: 'ready_to_restart',
                progress: { downloadedBytes: 25600000, totalBytes: 25600000, percent: 100 },
              },
              activeAcpOverride: {
                count: 2,
                runningCount: 1,
                waitingCount: 1,
                titles: ['Issue #153 Worker', 'PR Reviewer'],
              },
              openModal: true,
            });
            await delay(150);
            const warnEl = document.querySelector('[data-testid="update-active-acp-warning"]');
            const activeWarningVisible = Boolean(warnEl);
            const activeWarningText = warnEl?.textContent?.trim() ?? '';

            document.querySelector('[data-testid="update-restart-now-btn"]')?.click();
            await delay(120);
            const confirmBoxAppearsOnFirstRestartClick = Boolean(
              document.querySelector('[data-testid="update-restart-confirm-box"]') &&
                document.querySelector('[data-testid="update-confirm-restart-btn"]'),
            );

            // 5. Return to available & test "跳过此版本" hides HUD pill
            emitPreview({
              state: { status: 'available' },
              activeAcpOverride: null,
              openModal: true,
            });
            await delay(120);
            document.querySelector('[data-testid="app-update-skip-btn"]')?.click();
            await delay(150);
            const pillHiddenAfterSkip = !document.querySelector('[data-testid="hud-update-pill"]');

            // 6. Open Settings -> Desktop tab -> verify Version & Updates block, toggle & clear skip
            document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
            await delay(150);
            document.querySelector('[data-testid="settings-tab-desktop"]')?.click();
            await delay(150);

            const settingsVersionEl = document.querySelector('[data-testid="settings-updater-current-version"]');
            const settingsVersionVisible = Boolean(settingsVersionEl?.textContent?.includes('0.1.1'));
            const settingsSkippedRowVisible = Boolean(
              document.querySelector('[data-testid="settings-updater-skipped-row"]'),
            );

            const toggle = document.querySelector('[data-testid="settings-check-updates-toggle"]');
            const initialChecked = toggle ? toggle.checked : false;
            toggle?.click();
            await delay(120);
            const startupToggleFlipped = Boolean(toggle && toggle.checked !== initialChecked);

            document.querySelector('[data-testid="settings-clear-skipped-update-btn"]')?.click();
            await delay(150);
            const pillRestoredAfterClearSkip = Boolean(document.querySelector('[data-testid="hud-update-pill"]'));

            return {
              pillHiddenInitially,
              pillVisibleAfterAvailable,
              pillText,
              modalOpenedWithNotes,
              progressVisibleAfterUpdateClick,
              progressStatsText,
              activeWarningVisible,
              activeWarningText,
              confirmBoxAppearsOnFirstRestartClick,
              pillHiddenAfterSkip,
              settingsVersionVisible,
              settingsSkippedRowVisible,
              pillRestoredAfterClearSkip,
              startupToggleFlipped,
            };
          })()`);

          expect(result.pillHiddenInitially).toBe(true);
          expect(result.pillVisibleAfterAvailable).toBe(true);
          expect(result.pillText).toContain('0.2.0');
          expect(result.modalOpenedWithNotes).toBe(true);
          expect(result.progressVisibleAfterUpdateClick).toBe(true);
          expect(result.progressStatsText).toContain('64%');
          expect(result.activeWarningVisible).toBe(true);
          expect(result.activeWarningText).toContain('2');
          expect(result.confirmBoxAppearsOnFirstRestartClick).toBe(true);
          expect(result.pillHiddenAfterSkip).toBe(true);
          expect(result.settingsVersionVisible).toBe(true);
          expect(result.settingsSkippedRowVisible).toBe(true);
          expect(result.pillRestoredAfterClearSkip).toBe(true);
          expect(result.startupToggleFlipped).toBe(true);
        });
      });
    },
  );
});
