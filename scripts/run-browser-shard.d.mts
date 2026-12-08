export declare const DEFAULT_BROWSER_TEST_WEIGHT_MS: number;
export declare const BROWSER_TEST_WEIGHTS_MS: Readonly<Record<string, number>>;

export interface ParsedShardSpec {
  shardIndex: number;
  totalShards: number;
}

export interface BrowserShardBucket {
  shardIndex: number;
  totalShards: number;
  files: string[];
  totalWeightMs: number;
  weightsByFile: Record<string, number>;
}

export interface BrowserShardPlan {
  allFiles: string[];
  shards: BrowserShardBucket[];
  selected: BrowserShardBucket;
}

export interface GetBrowserShardPlanOptions {
  rootDir?: string;
  shardIndex: number;
  totalShards: number;
  weights?: Record<string, number>;
  defaultWeightMs?: number;
}

export type VitestRunner = (args: string[], cwd: string) => number;

export declare function discoverBrowserTestFiles(
  rootDir?: string,
  relativeDir?: string,
): string[];
export declare function parseShardSpec(rawSpec: string): ParsedShardSpec;
export declare function computeBalancedBrowserShards(
  testFiles: Iterable<string> | null | undefined,
  totalShards: number,
  weights?: Record<string, number>,
  defaultWeightMs?: number,
): BrowserShardBucket[];
export declare function getBrowserShardPlan(
  options: GetBrowserShardPlanOptions,
): BrowserShardPlan;
export declare function runBrowserShardCli(
  argv?: string[],
  defaultRootDir?: string,
  vitestRunner?: VitestRunner,
): { exitCode: number; plan: BrowserShardPlan };
