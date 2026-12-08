export declare const PNPM_OFFLINE_INSTALL_ARGS: readonly string[];
export declare const PREPARE_WORKTREE_USAGE: string;

export interface PrepareWorktreeCliOptions {
  dryRun: boolean;
  skipInstall: boolean;
  json: boolean;
  help: boolean;
  cwd: string;
}

export interface CargoConfigBuildSettings {
  rustcWrapper: string | null;
  targetDir: string | null;
}

export interface CommandProbeResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
}

export type CommandProbe = (
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) => CommandProbeResult;

export interface InstallRunResult {
  exitCode: number;
  error?: string | null;
}

export type InstallRunner = (
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) => InstallRunResult;

export interface WorktreeState {
  cwd: string;
  gitMode: 'worktree' | 'main-checkout' | 'none';
  isWorktree: boolean;
  gitDir: string | null;
  hasPackageJson: boolean;
  hasPnpmLock: boolean;
  hasNodeModules: boolean;
  hasPnpmModulesManifest: boolean;
  hasCargoToml: boolean;
}

export interface PnpmState {
  command: string;
  available: boolean;
  version: string | null;
  storePath: string | null;
  storeError: string | null;
  installCommand: string;
  error: string | null;
}

export type RustCacheStatus =
  | 'sccache-missing-binary'
  | 'both-active'
  | 'sccache-active'
  | 'custom-wrapper-active'
  | 'shared-target-dir'
  | 'sccache-installed-unconfigured'
  | 'unconfigured';

export interface RustCacheDiagnostics {
  status: RustCacheStatus;
  sccacheInstalled: boolean;
  sccacheVersion: string | null;
  sccacheActive: boolean;
  rustcWrapper: string | null;
  rustcWrapperSource: string | null;
  targetDir: string | null;
  targetDirSource: string | null;
  checkedConfigFiles: string[];
  recommendations: string[];
}

export type PrepareInstallStatus =
  | 'dry-run'
  | 'skipped'
  | 'skipped-no-package-json'
  | 'pnpm-missing'
  | 'installed'
  | 'failed';

export interface PrepareInstallSummary {
  status: PrepareInstallStatus;
  executed: boolean;
  command: string;
  args: string[];
  exitCode: number;
  durationMs: number;
  error: string | null;
}

export interface PrepareWorktreeReport {
  dryRun: boolean;
  skipInstall: boolean;
  worktree: WorktreeState;
  pnpm: PnpmState;
  rustCache: RustCacheDiagnostics;
  install: PrepareInstallSummary;
}

export interface RunPrepareWorktreeDeps {
  defaultCwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  commandProbe?: CommandProbe;
  readFile?: (filePath: string) => string | null;
  installRunner?: InstallRunner;
  log?: (message: string) => void;
  now?: () => number;
}

export declare function parsePrepareWorktreeArgs(argv?: string[]): PrepareWorktreeCliOptions;
export declare function parseCargoConfigBuildSettings(tomlText: string): CargoConfigBuildSettings;
export declare function inspectWorktreeState(cwd?: string): WorktreeState;
export declare function inspectPnpmState(options?: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  commandProbe?: CommandProbe;
}): PnpmState;
export declare function resolveCargoConfigCandidates(options?: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): string[];
export declare function inspectRustCache(options?: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  commandProbe?: CommandProbe;
  readFile?: (filePath: string) => string | null;
}): RustCacheDiagnostics;
export declare function formatPrepareWorktreeReport(report: PrepareWorktreeReport): string;
export declare function runPrepareWorktreeCli(
  argv?: string[],
  deps?: RunPrepareWorktreeDeps,
): {
  exitCode: number;
  report: PrepareWorktreeReport | null;
  installExecuted: boolean;
  installArgs: string[];
};
