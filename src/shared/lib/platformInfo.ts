/**
 * Cross-platform host OS detection helper shared across features and app shell.
 */
export function isMacPlatform(platformOverride?: string): boolean {
  if (typeof platformOverride === 'string') {
    return /mac|iphone|ipad|ipod/i.test(platformOverride);
  }
  if (typeof navigator === 'undefined') {
    return false;
  }
  const navPlatform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    '';
  return /mac|iphone|ipad|ipod/i.test(navPlatform);
}
