export declare const LEGACY_FROZEN_DIRS: readonly string[];
export declare const LEGACY_FROZEN_ROOT_FILES: readonly string[];
export declare const DEFAULT_BASELINE_REL_PATH: string;

export interface LegacyBaseline {
  version: number;
  frozenDirs: string[];
  frozenRootFiles: string[];
  files: string[];
}

export interface LegacyFreezeEvaluation {
  ok: boolean;
  added: string[];
  removed: string[];
  baselineCount: number;
  currentCount: number;
  frozenDirs: string[];
}

export interface LegacyFrozenCliOptions {
  write: boolean;
  json: boolean;
  help: boolean;
  root: string;
  baseline: string;
}

export declare function collectLegacyFiles(
  repoRoot: string,
  frozenDirs?: readonly string[],
  frozenRootFiles?: readonly string[],
): string[];

export declare function buildLegacyBaseline(repoRoot: string): LegacyBaseline;

export declare function writeLegacyBaseline(options: {
  repoRoot: string;
  baselinePath?: string;
}): LegacyBaseline;

export declare function evaluateLegacyFreeze(options: {
  repoRoot: string;
  baselinePath?: string;
  currentFiles?: string[];
}): LegacyFreezeEvaluation;

export declare function parseCheckLegacyArgs(argv?: string[]): LegacyFrozenCliOptions;

export declare function runCheckLegacyFrozenCli(argv?: string[], defaultRoot?: string): number;
