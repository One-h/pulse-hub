export declare const ZERO_SHA: string;
export declare const EMBEDDED_TAURI_WIDGET_IDS: readonly string[];
export declare const CI_OUTPUT_KEYS: readonly ['rust', 'tauri_build', 'web', 'browser'];

export interface CiMatchedFiles {
  rust: string[];
  tauri_build: string[];
  web: string[];
  browser: string[];
}

export interface CiChangeClassification {
  rust: boolean;
  tauri_build: boolean;
  web: boolean;
  browser: boolean;
  matched: CiMatchedFiles;
  ignoredMarkdown: string[];
}

export interface CiChangeDetectionResult extends CiChangeClassification {
  fallback: boolean;
  reason: string;
  changedFiles: string[];
}

export type GitRunner = (args: string[], cwd: string) => string;

export interface DetectCiChangesFromGitOptions {
  eventName: string;
  baseSha?: string;
  headSha?: string;
  cwd?: string;
  gitRunner?: GitRunner;
}

export declare function normalizeRepoPath(filePath: string): string;
export declare function isMarkdownPath(filePath: string): boolean;
export declare function classifyChangedPaths(
  changedFiles: Iterable<string> | null | undefined,
): CiChangeClassification;
export declare function detectCiChangesFromGit(
  options: DetectCiChangesFromGitOptions,
): CiChangeDetectionResult;
export declare function formatGithubOutputs(
  result: Pick<CiChangeClassification, 'rust' | 'tauri_build' | 'web' | 'browser'>,
): string;
export declare function runDetectCiChangesCli(
  argv?: string[],
  cwd?: string,
  gitRunner?: GitRunner,
): CiChangeDetectionResult;
