export declare const DEFAULT_GITHUB_REPO: string;

export interface PlatformAssetPair {
  archive: string;
  sig: string;
}

export type UpdaterPlatformKey = 'darwin-aarch64' | 'darwin-x86_64' | 'windows-x86_64';

export interface TauriLatestPlatformEntry {
  signature: string;
  url: string;
}

export interface TauriLatestManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Partial<Record<UpdaterPlatformKey, TauriLatestPlatformEntry>>;
}

export interface BuildLatestManifestOptions {
  assetsDir: string;
  version: string;
  tag: string;
  repo?: string;
  notes?: string;
  pubDate?: string;
}

export interface BuildLatestManifestResult {
  manifest: TauriLatestManifest | null;
  foundPlatforms: UpdaterPlatformKey[];
  missingPlatforms: UpdaterPlatformKey[];
}

export type UpdaterReleaseMode = 'signed-in-app' | 'check-only-fallback';

export interface FormatUpdaterModeSummaryOptions {
  manifest: TauriLatestManifest | null;
  foundPlatforms?: UpdaterPlatformKey[];
  missingPlatforms?: UpdaterPlatformKey[];
  tag?: string;
  repo?: string;
}

export declare function formatUpdaterModeSummary(
  options: FormatUpdaterModeSummaryOptions,
): string;
export declare function normalizeVersion(raw: string): string;
export declare function resolvePlatformAssetNames(
  version: string,
): Record<UpdaterPlatformKey, PlatformAssetPair>;
export declare function buildReleaseDownloadUrl(
  repo: string,
  tag: string,
  fileName: string,
): string;
export declare function buildLatestManifest(
  options: BuildLatestManifestOptions,
): BuildLatestManifestResult;
export declare function runGenerateLatestCli(
  argv?: string[],
  cwd?: string,
): BuildLatestManifestResult & {
  outPath: string | null;
  updaterMode: UpdaterReleaseMode;
  summaryMarkdown: string;
};
