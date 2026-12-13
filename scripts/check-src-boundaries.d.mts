export declare const ALLOWED_SRC_TOP_LEVEL_DIRS: readonly string[];
export declare const ALLOWED_SRC_TOP_LEVEL_FILES: readonly string[];
export declare const FEATURE_DOMAINS: readonly string[];

export interface SrcTopLevelEvaluation {
  ok: boolean;
  srcExists: boolean;
  unexpectedEntries: string[];
  missingRequiredDirs: string[];
  missingRequiredFiles: string[];
  missingFeatureIndexes: string[];
}

export declare function evaluateSrcTopLevel(repoRoot: string): SrcTopLevelEvaluation;
export declare function runCheckSrcBoundariesCli(argv?: string[], defaultRoot?: string): number;
