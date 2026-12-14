export declare const ADAPTER_PURITY_TARGETS: readonly string[];
export declare const AGENT_WORKSPACE_SRC_ROOT: string;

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
}

export declare function stripRustCommentsAndStrings(source: string): string;
export declare function maskCfgTestBlocks(strippedSource: string): string;
export declare function scanRustProductionSource(
  filePath: string,
  source: string,
): AdapterPurityViolation[];
export declare function scanReverseAdapterImports(
  filePath: string,
  source: string,
): AdapterPurityViolation[];
export declare function checkAdapterPurity(
  options?: CheckAdapterPurityOptions,
): AdapterPurityResult;
export declare function formatViolationsReport(result: AdapterPurityResult): string;
export declare function runAdapterPurityCli(argv?: string[], repoRoot?: string): number;
