import { afterAll, it } from 'vitest';
import {
  closeLocalSharedHeadlessBrowser,
  findChromeExecutable,
  isChromeRequired,
  SHARED_CHROME_URL_ENV,
} from './headlessChrome';

export function hasAvailableBrowser(): boolean {
  return Boolean(process.env[SHARED_CHROME_URL_ENV] || findChromeExecutable());
}

/**
 * Shared test helper for `tests/browser/*.test.ts` that skips when Chrome is unavailable locally,
 * fails loudly in CI (`PULSE_HUB_REQUIRE_CHROME=1`), and tears down any local fallback browser.
 */
export const browserIt = it.skipIf(!hasAvailableBrowser() && !isChromeRequired());

afterAll(async () => {
  await closeLocalSharedHeadlessBrowser();
});
