import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findChromeExecutable,
  isChromeRequired,
  launchHeadlessChrome,
  safeRemoveDir,
  SHARED_CHROME_STDERR_LOG_ENV,
  SHARED_CHROME_URL_ENV,
  SHARED_CHROME_WS_ENV,
  SHARED_VITE_CACHE_DIR_ENV,
  waitForJson,
  type HeadlessBrowserHandle,
} from './headlessChrome';

/**
 * Boot a single shared headless Chrome instance and Vite dep-cache for all serial browser tests.
 */
export async function setup(): Promise<() => Promise<void>> {
  const viteCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-vite-cache-'));
  process.env[SHARED_VITE_CACHE_DIR_ENV] = viteCacheDir;

  const chromeBin = findChromeExecutable();
  let browser: HeadlessBrowserHandle | null = null;

  if (!chromeBin) {
    if (isChromeRequired()) {
      await safeRemoveDir(viteCacheDir);
      throw new Error('No Chrome/Chromium executable found while PULSE_HUB_REQUIRE_CHROME=1.');
    }
    console.warn(
      '[browser-smoke] No Chrome/Chromium executable found; real-browser smoke tests will be skipped.',
    );
  } else {
    browser = await launchHeadlessChrome({ chromePath: chromeBin });
    process.env[SHARED_CHROME_URL_ENV] = browser.cdpHttpUrl;
    process.env[SHARED_CHROME_WS_ENV] = browser.browserWsUrl;
    process.env[SHARED_CHROME_STDERR_LOG_ENV] = browser.stderrLogPath;

    if (process.env.CI || isChromeRequired()) {
      const versionInfo = await waitForJson<{ Browser?: string }>(
        `${browser.cdpHttpUrl}/json/version`,
        3000,
      ).catch(() => null);
      const sanitizedArgs = browser.launchArgs.filter(
        (arg) => !arg.startsWith('--user-data-dir=') && arg !== 'about:blank',
      );
      console.log(
        `[browser-smoke] Launched ${versionInfo?.Browser ?? chromeBin} (${process.platform}) args=${sanitizedArgs.join(' ')}`,
      );
    }
  }

  return async () => {
    delete process.env[SHARED_CHROME_URL_ENV];
    delete process.env[SHARED_CHROME_WS_ENV];
    delete process.env[SHARED_CHROME_STDERR_LOG_ENV];
    delete process.env[SHARED_VITE_CACHE_DIR_ENV];

    if (browser) {
      await browser.close();
    }
    await safeRemoveDir(viteCacheDir);
  };
}
