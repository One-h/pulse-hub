import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Browser Updater Fallback Available & Up-To-Date States (Issue #182)', () => {
  browserIt(
    'renders degraded GitHub manual-download mode without in-app install button and transitions cleanly to up_to_date',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 500 });

          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-update-state', {
              detail: {
                state: {
                  currentVersion: '0.1.3',
                  status: 'available',
                  updaterConfigured: false,
                  availableRelease: {
                    version: '0.1.4',
                    notes: '### v0.1.4\\n- GitHub Releases API fallback on 404',
                    pubDate: '2026-12-08T10:30:00Z',
                    releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.1.4',
                    canInAppInstall: false,
                  },
                  progress: null,
                  error: null,
                },
                openModal: false,
              },
            }));
            return true;
          })()`);

          const pillText = await page.waitFor<string>(
            `(() => {
              const pill = document.querySelector('[data-testid="hud-update-pill"]');
              return pill ? (pill.textContent || '').trim() : null;
            })()`,
            8000,
          );
          expect(pillText).toContain('0.1.4');

          // Modal stays closed until user clicks the restrained HUD pill
          const modalClosedInitially = await page.evalJson<boolean>(
            `!document.querySelector('[data-testid="app-update-modal"]')`,
          );
          expect(modalClosedInitially).toBe(true);

          // Click HUD pill to open fallback update modal
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="hud-update-pill"]')?.click();
            return true;
          })()`);

          const fallbackModalState = await page.waitFor<{
            status: string | null;
            canInAppInstall: string | null;
            hasManualNotice: boolean;
            hasManualDownloadBtn: boolean;
            hasUpdateNowBtn: boolean;
            hasDuplicateGithubLink: boolean;
            hasErrorBox: boolean;
            notesText: string;
            versionChipText: string;
          }>(
            `(() => {
              const modal = document.querySelector('[data-testid="app-update-modal"]');
              if (!modal) return null;
              return {
                status: modal.getAttribute('data-update-status'),
                canInAppInstall: modal.getAttribute('data-can-in-app-install'),
                hasManualNotice: Boolean(document.querySelector('[data-testid="app-update-manual-notice"]')),
                hasManualDownloadBtn: Boolean(document.querySelector('[data-testid="app-update-manual-download-btn"]')),
                hasUpdateNowBtn: Boolean(document.querySelector('[data-testid="app-update-now-btn"]')),
                hasDuplicateGithubLink: Boolean(document.querySelector('[data-testid="app-update-github-link"]')),
                hasErrorBox: Boolean(document.querySelector('[data-testid="app-update-error-box"]')),
                notesText: document.querySelector('[data-testid="app-update-release-notes"]')?.textContent?.trim() ?? '',
                versionChipText: document.querySelector('[data-testid="app-update-version-chip"]')?.textContent?.trim() ?? '',
              };
            })()`,
            8000,
          );

          expect(fallbackModalState.status).toBe('available');
          expect(fallbackModalState.canInAppInstall).toBe('false');
          expect(fallbackModalState.hasManualNotice).toBe(true);
          expect(fallbackModalState.hasManualDownloadBtn).toBe(true);
          expect(fallbackModalState.hasUpdateNowBtn).toBe(false);
          expect(fallbackModalState.hasDuplicateGithubLink).toBe(false);
          expect(fallbackModalState.hasErrorBox).toBe(false);
          expect(fallbackModalState.notesText).toContain('GitHub Releases API fallback on 404');
          expect(fallbackModalState.versionChipText).toContain('0.1.3');
          expect(fallbackModalState.versionChipText).toContain('0.1.4');

          // Keyed client falling back on 404 (updaterConfigured: true, canInAppInstall: false)
          // must still block in-app install button
          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-update-state', {
              detail: {
                state: {
                  updaterConfigured: true,
                },
                openModal: true,
              },
            }));
            return true;
          })()`);

          const keyedFallbackStillManual = await page.waitFor<boolean>(
            `(() => {
              const modal = document.querySelector('[data-testid="app-update-modal"]');
              if (!modal) return null;
              const manualBtn = document.querySelector('[data-testid="app-update-manual-download-btn"]');
              const updateNowBtn = document.querySelector('[data-testid="app-update-now-btn"]');
              return Boolean(manualBtn && !updateNowBtn);
            })()`,
            8000,
          );
          expect(keyedFallbackStillManual).toBe(true);

          // Transition to up_to_date (404 fallback found same or older release)
          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-update-state', {
              detail: {
                state: {
                  status: 'up_to_date',
                  availableRelease: null,
                  error: null,
                },
                openModal: true,
              },
            }));
            return true;
          })()`);

          const upToDateState = await page.waitFor<{
            status: string | null;
            hasUpToDateBox: boolean;
            hasErrorBox: boolean;
            hasHudPill: boolean;
            hasRecheckBtn: boolean;
          }>(
            `(() => {
              const modal = document.querySelector('[data-testid="app-update-modal"]');
              if (!modal || modal.getAttribute('data-update-status') !== 'up_to_date') return null;
              return {
                status: modal.getAttribute('data-update-status'),
                hasUpToDateBox: Boolean(document.querySelector('[data-testid="app-update-uptodate-box"]')),
                hasErrorBox: Boolean(document.querySelector('[data-testid="app-update-error-box"]')),
                hasHudPill: Boolean(document.querySelector('[data-testid="hud-update-pill"]')),
                hasRecheckBtn: Boolean(document.querySelector('[data-testid="app-update-recheck-btn"]')),
              };
            })()`,
            8000,
          );

          expect(upToDateState.status).toBe('up_to_date');
          expect(upToDateState.hasUpToDateBox).toBe(true);
          expect(upToDateState.hasErrorBox).toBe(false);
          expect(upToDateState.hasHudPill).toBe(false);
          expect(upToDateState.hasRecheckBtn).toBe(true);
          expect(page.errors).toEqual([]);
        });
      });
    },
  );
});
