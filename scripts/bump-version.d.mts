export declare const BUMP_KEYWORDS: readonly ['patch', 'minor', 'major'];
export declare const CURRENT_KEYWORD: 'current';
export declare const SEMVER_RE: RegExp;

export type GitRunner = (args: string[], cwd: string) => string;

export interface ParsedSemver {
  raw: string;
  normalized: string;
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export interface CargoTomlInspection {
  hasPackageSection: boolean;
  hasWorkspacePackageSection: boolean;
  packageName: string | null;
  workspacePackageVersion: string | null;
  packageVersion: string | null;
  inheritsWorkspaceVersion: boolean;
}

export interface VersionEntry {
  target: string;
  version: string;
  source: 'explicit' | 'workspace' | 'lockfile';
}

export interface VersionMismatch {
  target: string;
  expected: string;
  actual: string;
}

export interface VersionConsistencyResult {
  ok: boolean;
  version: string;
  entries: VersionEntry[];
  mismatches: VersionMismatch[];
  errors: string[];
}

export interface BumpVersionOptions {
  target: string;
  cwd?: string;
  gitRunner?: GitRunner;
  skipTagCheck?: boolean;
  allowCurrent?: boolean;
  dryRun?: boolean;
}

export interface BumpVersionResult {
  previousVersion: string;
  version: string;
  tagName: string;
  updatedFiles: string[];
  verified: boolean;
  needsBump: boolean;
}

export interface TagVersionCheckResult extends VersionConsistencyResult {
  tagName: string;
}

export declare function parseSemver(rawVersion: string): ParsedSemver | null;
export declare function compareSemver(
  a: string | ParsedSemver,
  b: string | ParsedSemver,
): number;
export declare function resolveNextVersion(currentVersion: string, targetSpec: string): string;
export declare function readJsonVersion(jsonText: string, fileLabel?: string): string;
export declare function updateJsonTopLevelVersion(
  jsonText: string,
  nextVersion: string,
  fileLabel?: string,
): string;
export declare function parseWorkspaceMembers(rootCargoTomlText: string): string[];
export declare function inspectCargoToml(tomlText: string): CargoTomlInspection;
export declare function updateCargoTomlVersion(
  tomlText: string,
  nextVersion: string,
  targetSections: string[],
): { content: string; updatedCount: number };
export declare function inspectCargoLockWorkspaceVersions(
  lockText: string,
  workspaceCrateNames: Iterable<string>,
): {
  entries: Array<{ name: string; version: string | null }>;
  missing: string[];
};
export declare function updateCargoLockWorkspaceVersions(
  lockText: string,
  workspaceCrateNames: Iterable<string>,
  nextVersion: string,
): {
  content: string;
  updatedPackages: string[];
  missingPackages: string[];
};
export declare function gitTagExists(
  tagName: string,
  cwd?: string,
  gitRunner?: GitRunner,
): boolean;
export declare function checkVersionConsistency(options?: {
  cwd?: string;
}): VersionConsistencyResult;
export declare function checkTagMatchesVersion(
  tagName: string,
  options?: { cwd?: string },
): TagVersionCheckResult;
export declare function bumpVersion(options: BumpVersionOptions): BumpVersionResult;
export declare function runBumpVersionCli(
  argv?: string[],
  cwd?: string,
  gitRunner?: GitRunner,
): VersionConsistencyResult | TagVersionCheckResult | BumpVersionResult;
