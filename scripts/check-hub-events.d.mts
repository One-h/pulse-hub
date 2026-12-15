export declare const ALLOWED_RUST_HUB_EVENT_FILE: string;
export declare const ALLOWED_TS_CONTRACTS_PREFIX: string;
export declare const HUB_TOPIC_PREFIX_LITERAL: string;

export interface HubEventLiteralViolation {
  file: string;
  line: number;
  literal: string;
  snippet: string;
}

export interface HubEventCheckResult {
  ok: boolean;
  rustOnly: boolean;
  webOnly: boolean;
  scannedRustFiles: string[];
  scannedTsFiles: string[];
  violations: HubEventLiteralViolation[];
}

export interface CheckHubEventLiteralsOptions {
  repoRoot?: string;
  rustOnly?: boolean;
  webOnly?: boolean;
}

export declare function scanRustHubEventLiterals(
  filePath: string,
  source: string,
): HubEventLiteralViolation[];

export declare function scanTsHubEventLiterals(
  filePath: string,
  source: string,
  ts: typeof import('typescript'),
): HubEventLiteralViolation[];

export declare function checkHubEventLiterals(
  options?: CheckHubEventLiteralsOptions,
): Promise<HubEventCheckResult>;

export declare function formatHubEventsReport(result: HubEventCheckResult): string;

export declare function runCheckHubEventsCli(
  argv?: string[],
  defaultRoot?: string,
): Promise<number>;
