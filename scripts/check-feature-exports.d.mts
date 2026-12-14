export declare const DEFAULT_MAX_FEATURE_EXPORTS: number;

export interface WildcardExportOccurrence {
  line: number;
  moduleSpecifier: string;
}

export interface FeatureIndexAnalysis {
  exportCount: number;
  exportedSymbols: string[];
  wildcardExports: WildcardExportOccurrence[];
}

export interface FeatureExportsEntry {
  feature: string;
  file: string;
  exists: boolean;
  exportCount: number;
  exportedSymbols: string[];
  wildcardExports: WildcardExportOccurrence[];
  ok: boolean;
}

export interface FeatureExportsViolation {
  feature: string;
  file: string;
  reason: string;
  message: string;
  exportCount?: number;
  maxExports?: number;
}

export interface FeatureExportsEvaluation {
  ok: boolean;
  featuresDirExists: boolean;
  maxExports: number;
  features: FeatureExportsEntry[];
  violations: FeatureExportsViolation[];
}

export declare function analyzeFeatureIndexExports(
  filePath: string,
  content?: string,
): FeatureIndexAnalysis;

export declare function evaluateFeatureExports(
  repoRoot: string,
  options?: { maxExports?: number },
): FeatureExportsEvaluation;

export declare function runCheckFeatureExportsCli(
  argv?: string[],
  defaultRoot?: string,
): number;
