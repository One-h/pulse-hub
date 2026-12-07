import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatUpdaterModeSummary,
  resolvePlatformAssetNames,
  runGenerateLatestCli,
} from '../scripts/generate-updater-latest.mjs';
import { AppUpdateModal } from '../src/components/AppUpdateModal';
import type { AppUpdateState } from '../src/generated/protocol';
import { createInitialUpdateState } from '../src/hooks/useAppUpdater';
import { I18nProvider, getDictionary } from '../src/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release.yml');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-updater-fallback-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeFallbackAvailableState(overrides?: Partial<AppUpdateState>): AppUpdateState {
  return {
    ...createInitialUpdateState('0.1.3'),
    status: 'available',
    updaterConfigured: false,
    availableRelease: {
      version: '0.1.4',
      notes: '### Release Highlights\n- Improved update detection stability\n- Faster workspace startup',
      pubDate: '2026-12-08T10:30:00Z',
      releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.1.4',
      canInAppInstall: false,
    },
    ...overrides,
  };
}

function renderModal(
  state: AppUpdateState,
  locale: 'zh-CN' | 'en-US',
  developerMode = false,
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(AppUpdateModal, {
        open: true,
        state,
        activeAcpSummary: { count: 0, runningCount: 0, waitingCount: 0, titles: [] },
        developerMode,
        onCheckAgain: () => {},
        onUpdateNow: () => {},
        onRestartNow: () => {},
        onRemindLater: () => {},
        onSkipVersion: () => {},
        onOpenReleasePage: () => {},
        onClose: () => {},
      }),
    ),
  );
}

describe('L1: Updater 404 & Keyless Fallback UI + Release CI Clarity (Issue #182)', () => {
  it('renders manual GitHub download guidance when canInAppInstall is false and never offers unverified in-app install', () => {
    const zhHtml = renderModal(makeFallbackAvailableState(), 'zh-CN', false);
    expect(zhHtml).toContain('data-update-status="available"');
    expect(zhHtml).toContain('data-can-in-app-install="false"');
    expect(zhHtml).toContain('data-testid="app-update-manual-notice"');
    expect(zhHtml).toContain('data-testid="app-update-manual-download-btn"');
    expect(zhHtml).toContain('data-testid="app-update-release-notes"');
    expect(zhHtml).not.toContain('data-testid="app-update-now-btn"');
    expect(zhHtml).not.toContain('data-testid="app-update-github-link"');
    expect(zhHtml).not.toContain('data-testid="app-update-dev-meta"');
    expect(zhHtml).not.toContain('latest.json');
    expect(zhHtml).not.toContain('Ed25519');
    expect(zhHtml).not.toContain('TAURI_SIGNING_PRIVATE_KEY');

    const enHtml = renderModal(makeFallbackAvailableState(), 'en-US', false);
    expect(enHtml).not.toMatch(CJK_RE);
    expect(enHtml).toContain('data-testid="app-update-manual-notice"');
    expect(enHtml).toContain('data-testid="app-update-manual-download-btn"');
    expect(enHtml).not.toContain('data-testid="app-update-now-btn"');

    // Signed client falling back on 404 still blocks in-app install and surfaces clear dev metadata in dev mode
    const keyedFallbackState = makeFallbackAvailableState({ updaterConfigured: true });
    const zhDevHtml = renderModal(keyedFallbackState, 'zh-CN', true);
    expect(zhDevHtml).not.toContain('data-testid="app-update-now-btn"');
    expect(zhDevHtml).toContain('data-testid="app-update-dev-meta"');
    expect(zhDevHtml).toContain(getDictionary('zh-CN').updater.devSignatureReleaseFallback);

    const enDevHtml = renderModal(keyedFallbackState, 'en-US', true);
    expect(enDevHtml).not.toMatch(CJK_RE);
    expect(enDevHtml).toContain(getDictionary('en-US').updater.devSignatureReleaseFallback);
  });

  it('renders clean up_to_date state after fallback check without error box', () => {
    const upToDateState: AppUpdateState = {
      ...createInitialUpdateState('0.1.3'),
      status: 'up_to_date',
      updaterConfigured: false,
      availableRelease: null,
      error: null,
    };

    const zhHtml = renderModal(upToDateState, 'zh-CN', false);
    expect(zhHtml).toContain('data-update-status="up_to_date"');
    expect(zhHtml).toContain('data-testid="app-update-uptodate-box"');
    expect(zhHtml).not.toContain('data-testid="app-update-error-box"');
    expect(zhHtml).not.toContain('404');

    const enHtml = renderModal(upToDateState, 'en-US', false);
    expect(enHtml).not.toMatch(CJK_RE);
    expect(enHtml).toContain('data-testid="app-update-uptodate-box"');
    expect(enHtml).not.toContain('data-testid="app-update-error-box"');
  });

  it('emits tiered updater status logs and job summary in generate-updater-latest.mjs and release.yml', () => {
    const dir = makeTempDir();
    const summaryPath = path.join(dir, 'summary.md');
    fs.writeFileSync(path.join(dir, 'Pulse-Hub_0.1.4_aarch64.dmg'), 'unsigned-dmg');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const fallbackResult = runGenerateLatestCli([
      '--assets-dir',
      dir,
      '--version',
      '0.1.4',
      '--tag',
      'v0.1.4',
      '--repo',
      'One-h/pulse-hub',
      '--out',
      path.join(dir, 'latest.json'),
      '--summary-file',
      summaryPath,
    ]);

    expect(fallbackResult.manifest).toBeNull();
    expect(fallbackResult.updaterMode).toBe('check-only-fallback');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('GitHub Releases API'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('TAURI_SIGNING_PRIVATE_KEY'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('TAURI_UPDATER_PUBKEY'));

    const fallbackSummary = fs.readFileSync(summaryPath, 'utf8');
    expect(fallbackSummary).toContain('check-only-fallback');
    expect(fallbackSummary).toContain('GitHub Releases API');
    expect(fallbackSummary).toContain('TAURI_SIGNING_PRIVATE_KEY');
    expect(fallbackSummary).toContain('TAURI_UPDATER_PUBKEY');

    // Signed path writes signed-in-app summary
    const signedDir = makeTempDir();
    const signedSummaryPath = path.join(signedDir, 'signed-summary.md');
    const assets = resolvePlatformAssetNames('0.1.4');
    for (const [platform, files] of Object.entries(assets)) {
      fs.writeFileSync(path.join(signedDir, files.archive), `bin-${platform}`);
      fs.writeFileSync(path.join(signedDir, files.sig), `sig-${platform}`);
    }
    const signedResult = runGenerateLatestCli([
      '--assets-dir',
      signedDir,
      '--version',
      '0.1.4',
      '--tag',
      'v0.1.4',
      '--repo',
      'One-h/pulse-hub',
      '--out',
      path.join(signedDir, 'latest.json'),
      '--summary-file',
      signedSummaryPath,
    ]);
    expect(signedResult.updaterMode).toBe('signed-in-app');
    const signedSummary = fs.readFileSync(signedSummaryPath, 'utf8');
    expect(signedSummary).toContain('signed-in-app');
    expect(signedSummary).toContain('darwin-aarch64');

    expect(
      formatUpdaterModeSummary({
        manifest: null,
        tag: 'v0.1.4',
      }),
    ).toContain('TAURI_UPDATER_PUBKEY');

    const releaseYml = fs.readFileSync(RELEASE_WORKFLOW_PATH, 'utf8');
    expect(releaseYml).toContain('--summary-file');
    expect(releaseYml).toContain('updater_mode=');
    expect(releaseYml).toContain('check-only-fallback');
    expect(releaseYml).toContain('TAURI_UPDATER_PUBKEY');
  });
});
