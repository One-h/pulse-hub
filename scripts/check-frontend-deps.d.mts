export declare const FEATURE_LAYERS: Readonly<Record<string, number>>;
export declare const ALLOWED_FEATURES: readonly string[];

export interface FrontendDepViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
  specifier?: string;
  target?: string;
}

export interface DependencyCycle {
  nodes: string[];
  trail: string[];
}

export interface FrontendDepsEvaluation {
  ok: boolean;
  srcExists: boolean;
  scannedFiles: number;
  violations: FrontendDepViolation[];
  fileCycles: DependencyCycle[];
  featureCycles: DependencyCycle[];
  featureEdges: Record<string, string[]>;
}

export declare function findDirectedCycles(
  nodes: Iterable<string>,
  adjMap: ReadonlyMap<string, ReadonlySet<string>>,
): string[][];

export declare function evaluateFrontendDeps(repoRoot: string): FrontendDepsEvaluation;

export declare function runCheckFrontendDepsCli(
  argv?: string[],
  defaultRoot?: string,
): number;
