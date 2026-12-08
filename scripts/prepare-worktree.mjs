import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PNPM_OFFLINE_INSTALL_ARGS = Object.freeze([
  'install',
  '--frozen-lockfile',
  '--prefer-offline',
]);

export const PREPARE_WORKTREE_USAGE = `Usage: node scripts/prepare-worktree.mjs [options]

Prepare a Pulse Hub git worktree by linking Node dependencies from the local pnpm store
(--frozen-lockfile --prefer-offline) and running read-only diagnostics for Rust build
caches (sccache / CARGO_TARGET_DIR). Never modifies global user configuration files.

Options:
  --dry-run       Preview the pnpm install command and print cache diagnostics without installing
  --skip-install  Run read-only diagnostics only (alias: --check-only)
  --check-only    Alias for --skip-install
  --cwd <path>    Target worktree directory (defaults to current working directory)
  --json          Output structured JSON report
  -h, --help      Show this help message
`;

export function parsePrepareWorktreeArgs(argv = []) {
  const opts = {
    dryRun: false,
    skipInstall: false,
    json: false,
    help: false,
    cwd: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-install' || arg === '--check-only') {
      opts.skipInstall = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg.startsWith('--cwd=')) {
      const value = arg.slice('--cwd='.length).trim();
      if (!value) {
        throw new Error('Missing value for --cwd.');
      }
      opts.cwd = value;
    } else if (arg === '--cwd') {
      const value = argv[++i];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --cwd.');
      }
      opts.cwd = value.trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }

  return line;
}

function parseTomlStringValue(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.length < 2) {
    return null;
  }

  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : null;
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      return inner.length > 0 ? inner : null;
    }
  }

  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1).trim();
    return inner.length > 0 ? inner : null;
  }

  return null;
}

/**
 * Minimal read-only parser for Cargo `config.toml` `[build]` settings:
 * extracts `rustc-wrapper` and `target-dir` (table or dotted-key syntax).
 */
export function parseCargoConfigBuildSettings(tomlText) {
  let currentSection = '';
  let rustcWrapper = null;
  let targetDir = null;

  for (const rawLine of String(tomlText ?? '').split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('[')) {
      const sectionMatch = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
      currentSection = sectionMatch ? sectionMatch[1].trim() : '';
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const rawKey = line.slice(0, eqIndex).trim();
    const rawValue = line.slice(eqIndex + 1).trim();
    const fullKey = currentSection ? `${currentSection}.${rawKey}` : rawKey;

    if (fullKey === 'build.rustc-wrapper') {
      const parsed = parseTomlStringValue(rawValue);
      if (parsed !== null) {
        rustcWrapper = parsed;
      }
    } else if (fullKey === 'build.target-dir') {
      const parsed = parseTomlStringValue(rawValue);
      if (parsed !== null) {
        targetDir = parsed;
      }
    }
  }

  return { rustcWrapper, targetDir };
}

function isSccacheWrapper(wrapperValue) {
  if (!wrapperValue) {
    return false;
  }
  const normalized = String(wrapperValue).trim().replace(/\\/g, '/');
  const base = path.posix.basename(normalized).toLowerCase();
  return base === 'sccache' || base === 'sccache.exe';
}

function defaultReadFileIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function defaultCommandProbe(command, args, cwd, env) {
  try {
    const result = spawnSync(command, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) {
      return {
        ok: false,
        status: null,
        stdout: '',
        stderr: result.error.message,
      };
    }
    return {
      ok: result.status === 0,
      status: result.status,
      stdout: String(result.stdout ?? '').trim(),
      stderr: String(result.stderr ?? '').trim(),
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

function defaultInstallRunner(command, args, cwd, env) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    return {
      exitCode: 1,
      error: result.error.message,
    };
  }
  return {
    exitCode: result.status ?? 1,
    error: null,
  };
}

export function inspectWorktreeState(cwd = process.cwd()) {
  const resolvedCwd = path.resolve(cwd);
  const gitPath = path.join(resolvedCwd, '.git');
  let gitMode = 'none';
  let gitDir = null;

  try {
    const stat = fs.lstatSync(gitPath);
    if (stat.isFile()) {
      gitMode = 'worktree';
      const content = fs.readFileSync(gitPath, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      gitDir = match ? match[1].trim() : null;
    } else if (stat.isDirectory()) {
      gitMode = 'main-checkout';
      gitDir = gitPath;
    }
  } catch {
    gitMode = 'none';
  }

  const hasPackageJson = fs.existsSync(path.join(resolvedCwd, 'package.json'));
  const hasPnpmLock = fs.existsSync(path.join(resolvedCwd, 'pnpm-lock.yaml'));
  const hasNodeModules = fs.existsSync(path.join(resolvedCwd, 'node_modules'));
  const hasPnpmModulesManifest = fs.existsSync(
    path.join(resolvedCwd, 'node_modules', '.modules.yaml'),
  );
  const hasCargoToml = fs.existsSync(path.join(resolvedCwd, 'Cargo.toml'));

  return {
    cwd: resolvedCwd,
    gitMode,
    isWorktree: gitMode === 'worktree',
    gitDir,
    hasPackageJson,
    hasPnpmLock,
    hasNodeModules,
    hasPnpmModulesManifest,
    hasCargoToml,
  };
}

export function inspectPnpmState({
  cwd = process.cwd(),
  env = process.env,
  platform = process.platform,
  commandProbe = defaultCommandProbe,
} = {}) {
  const pnpmCmd = platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const versionProbe = commandProbe(pnpmCmd, ['--version'], cwd, env);
  const available = versionProbe.ok;
  const version = available ? versionProbe.stdout.split(/\r?\n/)[0]?.trim() || null : null;

  let storePath = null;
  let storeError = null;
  if (available) {
    const storeProbe = commandProbe(pnpmCmd, ['store', 'path'], cwd, env);
    if (storeProbe.ok && storeProbe.stdout) {
      storePath = storeProbe.stdout.split(/\r?\n/)[0]?.trim() || null;
    } else if (storeProbe.stderr) {
      storeError = storeProbe.stderr;
    }
  }

  return {
    command: pnpmCmd,
    available,
    version,
    storePath,
    storeError,
    installCommand: `pnpm ${PNPM_OFFLINE_INSTALL_ARGS.join(' ')}`,
    error: available ? null : versionProbe.stderr || 'pnpm not found in PATH',
  };
}

export function resolveCargoConfigCandidates({
  cwd = process.cwd(),
  env = process.env,
  homeDir = os.homedir(),
} = {}) {
  const resolvedCwd = path.resolve(cwd);
  const effectiveHome = homeDir || env.HOME || env.USERPROFILE || '';
  const cargoHome = env.CARGO_HOME?.trim()
    ? path.resolve(env.CARGO_HOME.trim())
    : effectiveHome
      ? path.join(effectiveHome, '.cargo')
      : '';

  const candidates = [
    path.join(resolvedCwd, '.cargo', 'config.toml'),
    path.join(resolvedCwd, '.cargo', 'config'),
  ];
  if (cargoHome) {
    candidates.push(path.join(cargoHome, 'config.toml'));
    candidates.push(path.join(cargoHome, 'config'));
  }

  const deduped = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      deduped.push(resolved);
    }
  }
  return deduped;
}

export function inspectRustCache({
  cwd = process.cwd(),
  env = process.env,
  homeDir = os.homedir(),
  commandProbe = defaultCommandProbe,
  readFile = defaultReadFileIfExists,
} = {}) {
  const sccacheProbe = commandProbe('sccache', ['--version'], cwd, env);
  const sccacheInstalled = sccacheProbe.ok;
  const sccacheVersion = sccacheInstalled
    ? sccacheProbe.stdout.split(/\r?\n/)[0]?.trim() || null
    : null;

  let rustcWrapper = null;
  let rustcWrapperSource = null;
  let targetDir = null;
  let targetDirSource = null;

  if (env.RUSTC_WRAPPER?.trim()) {
    rustcWrapper = env.RUSTC_WRAPPER.trim();
    rustcWrapperSource = 'env:RUSTC_WRAPPER';
  } else if (env.CARGO_BUILD_RUSTC_WRAPPER?.trim()) {
    rustcWrapper = env.CARGO_BUILD_RUSTC_WRAPPER.trim();
    rustcWrapperSource = 'env:CARGO_BUILD_RUSTC_WRAPPER';
  }

  if (env.CARGO_TARGET_DIR?.trim()) {
    targetDir = env.CARGO_TARGET_DIR.trim();
    targetDirSource = 'env:CARGO_TARGET_DIR';
  } else if (env.CARGO_BUILD_TARGET_DIR?.trim()) {
    targetDir = env.CARGO_BUILD_TARGET_DIR.trim();
    targetDirSource = 'env:CARGO_BUILD_TARGET_DIR';
  }

  const checkedConfigFiles = [];
  for (const configPath of resolveCargoConfigCandidates({ cwd, env, homeDir })) {
    const content = readFile(configPath);
    if (content === null) {
      continue;
    }
    checkedConfigFiles.push(configPath);
    const parsed = parseCargoConfigBuildSettings(content);
    if (!rustcWrapper && parsed.rustcWrapper) {
      rustcWrapper = parsed.rustcWrapper;
      rustcWrapperSource = `cargo-config:${configPath}`;
    }
    if (!targetDir && parsed.targetDir) {
      targetDir = parsed.targetDir;
      targetDirSource = `cargo-config:${configPath}`;
    }
  }

  const wrapperUsesSccache = isSccacheWrapper(rustcWrapper);
  const sccacheActive = wrapperUsesSccache && sccacheInstalled;

  let status = 'unconfigured';
  if (wrapperUsesSccache && !sccacheInstalled) {
    status = 'sccache-missing-binary';
  } else if (sccacheActive && targetDir) {
    status = 'both-active';
  } else if (sccacheActive) {
    status = 'sccache-active';
  } else if (rustcWrapper) {
    status = 'custom-wrapper-active';
  } else if (targetDir) {
    status = 'shared-target-dir';
  } else if (sccacheInstalled) {
    status = 'sccache-installed-unconfigured';
  }

  const recommendations = [];
  if (status === 'sccache-missing-binary') {
    recommendations.push(
      `rustc-wrapper points to "${rustcWrapper}" (${rustcWrapperSource}), but "sccache" was not found on PATH. Install sccache (e.g. "brew install sccache" or "cargo install sccache --locked") or unset RUSTC_WRAPPER.`,
    );
  } else if (status === 'sccache-installed-unconfigured') {
    recommendations.push(
      'sccache is installed but not enabled for Cargo. Add `export RUSTC_WRAPPER=sccache` to your shell profile or set `[build] rustc-wrapper = "sccache"` in `~/.cargo/config.toml` for lock-free cache sharing across worktrees.',
    );
  } else if (status === 'unconfigured') {
    recommendations.push(
      'Recommended (parallel worktrees, zero lock contention): install sccache (`brew install sccache` or `cargo install sccache --locked`) and configure `export RUSTC_WRAPPER=sccache` (or `[build] rustc-wrapper = "sccache"` in `~/.cargo/config.toml`).',
    );
    recommendations.push(
      'Alternative (low concurrency, saves 3-7 GB/worktree): export a shared `CARGO_TARGET_DIR="$HOME/.cache/pulse-hub-cargo-target"`.',
    );
  } else if (status === 'shared-target-dir' && sccacheInstalled) {
    recommendations.push(
      'Shared CARGO_TARGET_DIR is active. Because sccache is also installed, consider enabling `RUSTC_WRAPPER=sccache` if you compile multiple worktrees concurrently to avoid Cargo target directory lock waits.',
    );
  } else if (status === 'shared-target-dir') {
    recommendations.push(
      'Shared CARGO_TARGET_DIR is active (reuses build artifacts and avoids 3-7 GB/worktree duplication). For parallel multi-worktree Cargo builds without lock waits, consider adding `sccache`.',
    );
  }

  return {
    status,
    sccacheInstalled,
    sccacheVersion,
    sccacheActive,
    rustcWrapper,
    rustcWrapperSource,
    targetDir,
    targetDirSource,
    checkedConfigFiles,
    recommendations,
  };
}

export function formatPrepareWorktreeReport(report) {
  const lines = [];
  const { worktree, pnpm, rustCache, install } = report;

  lines.push(`[prepare-worktree] Directory: ${worktree.cwd} (${worktree.gitMode})`);
  lines.push(
    `[prepare-worktree] Node deps: node_modules=${worktree.hasNodeModules ? 'present' : 'missing'}, pnpm=${pnpm.available ? `v${pnpm.version ?? 'unknown'}` : 'missing'}`,
  );
  if (pnpm.storePath) {
    lines.push(`[prepare-worktree] pnpm store: ${pnpm.storePath}`);
  }

  if (install.status === 'dry-run') {
    lines.push(`[prepare-worktree] Dry-run install command: ${pnpm.installCommand}`);
  } else if (install.status === 'skipped') {
    lines.push('[prepare-worktree] Install skipped (--skip-install / --check-only).');
  } else if (install.status === 'skipped-no-package-json') {
    lines.push('[prepare-worktree] Install skipped (no package.json in target directory).');
  } else if (install.status === 'pnpm-missing') {
    lines.push(`[prepare-worktree] ERROR: pnpm not found (${pnpm.error}).`);
  } else if (install.status === 'installed') {
    lines.push(
      `[prepare-worktree] Offline install succeeded in ${install.durationMs}ms: ${pnpm.installCommand}`,
    );
  } else if (install.status === 'failed') {
    lines.push(
      `[prepare-worktree] Offline install failed (exit ${install.exitCode}). If the local pnpm store is missing a newly added package, run: pnpm install --frozen-lockfile`,
    );
  }

  lines.push(`[prepare-worktree] Rust cache status: ${rustCache.status}`);
  lines.push(
    `[prepare-worktree]   sccache: ${rustCache.sccacheInstalled ? `installed (${rustCache.sccacheVersion ?? 'available'})` : 'not installed'} | rustc-wrapper=${rustCache.rustcWrapper ? `${rustCache.rustcWrapper} (${rustCache.rustcWrapperSource})` : 'unset'}`,
  );
  lines.push(
    `[prepare-worktree]   CARGO_TARGET_DIR: ${rustCache.targetDir ? `${rustCache.targetDir} (${rustCache.targetDirSource})` : 'unset (per-worktree target/)'}`,
  );
  if (rustCache.recommendations.length > 0) {
    lines.push('[prepare-worktree] Recommendations:');
    for (const tip of rustCache.recommendations) {
      lines.push(`[prepare-worktree]   - ${tip}`);
    }
  }

  return lines.join('\n');
}

export function runPrepareWorktreeCli(argv = process.argv.slice(2), deps = {}) {
  const opts = parsePrepareWorktreeArgs(argv);
  const log = deps.log ?? console.log;
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? os.homedir();
  const commandProbe = deps.commandProbe ?? defaultCommandProbe;
  const readFile = deps.readFile ?? defaultReadFileIfExists;
  const installRunner = deps.installRunner ?? defaultInstallRunner;
  const now = deps.now ?? Date.now;

  if (opts.help) {
    log(PREPARE_WORKTREE_USAGE.trimEnd());
    return {
      exitCode: 0,
      report: null,
      installExecuted: false,
      installArgs: [...PNPM_OFFLINE_INSTALL_ARGS],
    };
  }

  const targetCwd = opts.cwd ? path.resolve(opts.cwd) : path.resolve(deps.defaultCwd ?? process.cwd());
  let worktree = inspectWorktreeState(targetCwd);
  const pnpm = inspectPnpmState({ cwd: targetCwd, env, platform, commandProbe });
  const rustCache = inspectRustCache({ cwd: targetCwd, env, homeDir, commandProbe, readFile });

  const install = {
    status: 'skipped',
    executed: false,
    command: pnpm.installCommand,
    args: [...PNPM_OFFLINE_INSTALL_ARGS],
    exitCode: 0,
    durationMs: 0,
    error: null,
  };

  let exitCode = 0;

  if (opts.dryRun) {
    install.status = 'dry-run';
  } else if (opts.skipInstall) {
    install.status = 'skipped';
  } else if (!worktree.hasPackageJson) {
    install.status = 'skipped-no-package-json';
  } else if (!pnpm.available) {
    install.status = 'pnpm-missing';
    install.exitCode = 1;
    install.error = pnpm.error;
    exitCode = 1;
  } else {
    const startMs = now();
    const runResult = installRunner(pnpm.command, [...PNPM_OFFLINE_INSTALL_ARGS], targetCwd, env);
    install.executed = true;
    install.durationMs = Math.max(0, now() - startMs);
    install.exitCode = runResult.exitCode;
    install.error = runResult.error ?? null;
    if (runResult.exitCode === 0) {
      install.status = 'installed';
      worktree = inspectWorktreeState(targetCwd);
    } else {
      install.status = 'failed';
      exitCode = runResult.exitCode;
    }
  }

  const report = {
    dryRun: opts.dryRun,
    skipInstall: opts.skipInstall,
    worktree,
    pnpm,
    rustCache,
    install,
  };

  if (opts.json) {
    log(JSON.stringify(report, null, 2));
  } else {
    log(formatPrepareWorktreeReport(report));
  }

  return {
    exitCode,
    report,
    installExecuted: install.executed,
    installArgs: install.args,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { exitCode } = runPrepareWorktreeCli();
    process.exit(exitCode);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
