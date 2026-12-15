export declare const ADAPTER_PURITY_TARGETS: readonly string[];
export declare const AGENT_WORKSPACE_SRC_ROOT: string;
export declare const CRATES_ROOT: string;

export interface LineBudgetLimits {
  readonly mcpToolsMaxLines: number;
  readonly tauriCommandsMaxLines: number;
  readonly serviceMaxLines: number;
}

export declare const LINE_BUDGET_LIMITS: LineBudgetLimits;

export interface RuntimeComplexityException {
  readonly pattern: string;
  readonly match: (relPosixPath: string) => boolean;
  readonly reason: string;
}

export declare const LINE_BUDGET_RUNTIME_EXCEPTIONS: readonly RuntimeComplexityException[];

export interface AdapterPurityViolation {
  file: string;
  line: number;
  rule: string;
  snippet: string;
}

export interface AdapterPurityResult {
  scannedFiles: string[];
  violations: AdapterPurityViolation[];
  ok: boolean;
}

export interface CheckAdapterPurityOptions {
  repoRoot?: string;
  targets?: readonly string[];
  reverseDepRoot?: string;
  cratesRoot?: string;
  lineBudgetLimits?: LineBudgetLimits;
}

export declare function stripRustCommentsAndStrings(source: string): string;
export declare function extractCfgTestSpans(
  strippedSource: string,
): Array<{ start: number; end: number }>;
export declare function maskCfgTestBlocks(strippedSource: string): string;
export declare function countRustProductionLines(source: string): number;
export declare function isRuntimeComplexityException(relPosixPath: string): boolean;
export declare function resolveLineBudgetForFile(
  relPosixPath: string,
  limits?: LineBudgetLimits,
): { rule: string; maxLines: number } | null;
export declare function scanRustProductionSource(
  filePath: string,
  source: string,
): AdapterPurityViolation[];
export declare function scanReverseAdapterImports(
  filePath: string,
  source: string,
): AdapterPurityViolation[];
export declare function scanFileLineBudget(
  filePath: string,
  source: string,
  limits?: LineBudgetLimits,
): AdapterPurityViolation | null;
export declare function checkAdapterPurity(
  options?: CheckAdapterPurityOptions,
): AdapterPurityResult;
export declare function formatViolationsReport(result: AdapterPurityResult): string;
export declare function runAdapterPurityCli(argv?: string[], repoRoot?: string): number;
