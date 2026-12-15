export declare const HUB_CONTRACTS_SRC_ROOT: string;
export declare const HUB_STORE_SRC_ROOT: string;
export declare const ALLOWED_CONTRACTS_PUB_FN_PREFIXES: readonly string[];
export declare const FORBIDDEN_DOMAIN_FN_PREFIXES: readonly string[];

export interface ContractsPubFnAllowlistEntry {
  readonly file: string;
  readonly name: string;
  readonly reason: string;
}

export declare const CONTRACTS_PUB_FN_ALLOWLIST: readonly ContractsPubFnAllowlistEntry[];

export interface ContractsPurityViolation {
  file: string;
  line: number;
  rule: string;
  name: string;
  snippet: string;
}

export interface ContractsPurityResult {
  ok: boolean;
  scannedFiles: string[];
  contractsFileCount: number;
  storeFileCount: number;
  violations: ContractsPurityViolation[];
}

export interface CheckContractsPurityOptions {
  repoRoot?: string;
  contractsRoot?: string;
  storeRoot?: string;
}

export declare function scanContractsRustSource(
  filePath: string,
  source: string,
): ContractsPurityViolation[];

export declare function scanHubStoreRustSource(
  filePath: string,
  source: string,
): ContractsPurityViolation[];

export declare function checkContractsPurity(
  options?: CheckContractsPurityOptions,
): ContractsPurityResult;

export declare function formatContractsPurityReport(result: ContractsPurityResult): string;

export declare function runContractsPurityCli(argv?: string[], defaultRoot?: string): number;
