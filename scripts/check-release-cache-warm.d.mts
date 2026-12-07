export declare const RELEASE_COMMIT_TITLE_REGEX: RegExp;
export declare const ZERO_SHA: string;

export interface CargoTomlDiffEntry {
  before: string | null;
  after: string | null;
}

export interface ReleaseCacheWarmDecisionInput {
  eventName: string;
  commitTitles?: string[];
  changedFiles?: string[];
  cargoTomlDiffs?: Record<string, CargoTomlDiffEntry>;
  cargoLockBefore?: string | null;
  cargoLockAfter?: string | null;
  workspaceCrateNames?: Iterable<string>;
}

export interface ReleaseCacheWarmDecision {
  shouldWarm: boolean;
  reason: string;
}

export type GitRunner = (args: string[], cwd: string) => string;

export interface EvaluateFromGitOptions {
  eventName: string;
  beforeSha?: string;
  afterSha?: string;
  cwd?: string;
  gitRunner?: GitRunner;
}

export declare function normalizeCargoTomlForVersionCheck(tomlText: string): string;
export declare function isCargoTomlVersionOnlyChange(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
): boolean;
export declare function parseWorkspaceMembers(rootCargoTomlText: string): string[];
export declare function parsePackageName(cargoTomlText: string): string | null;
export declare function discoverWorkspaceCrateNames(
  rootCargoTomlText: string | null | undefined,
  readMemberCargoToml: (memberTomlPath: string) => string | null | undefined,
): Set<string>;
export declare function normalizeCargoLockForWorkspaceVersionCheck(
  lockText: string,
  workspaceCrateNames: Iterable<string>,
): string;
export declare function isCargoLockWorkspaceVersionOnlyChange(
  beforeLock: string | null | undefined,
  afterLock: string | null | undefined,
  workspaceCrateNames: Iterable<string>,
): boolean;
export declare function evaluateReleaseCacheWarmDecision(
  input: ReleaseCacheWarmDecisionInput,
): ReleaseCacheWarmDecision;
export declare function evaluateReleaseCacheWarmFromGit(
  options: EvaluateFromGitOptions,
): ReleaseCacheWarmDecision;
export declare function runCheckReleaseCacheWarmCli(
  argv?: string[],
  cwd?: string,
  gitRunner?: GitRunner,
): ReleaseCacheWarmDecision;
