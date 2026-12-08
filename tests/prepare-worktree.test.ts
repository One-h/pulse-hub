import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PNPM_OFFLINE_INSTALL_ARGS,
  formatPrepareWorktreeReport,
  inspectPnpmState,
  inspectRustCache,
  inspectWorktreeState,
  parseCargoConfigBuildSettings,
  parsePrepareWorktreeArgs,
  runPrepareWorktreeCli,
  type CommandProbe,
  type InstallRunner,
  type PrepareWorktreeReport,
} from '../scripts/prepare-worktree.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockProbe(
  responses: Record<string, { ok: boolean; stdout?: string; stderr?: string; status?: number | null }>,
): CommandProbe {
  return (command, args) => {
    const key = `${command} ${args.join(' ')}`.trim();
    const res = responses[key];
    if (!res) {
      return { ok: false, status: 127, stdout: '', stderr: `not found: ${key}` };
    }
    return {
      ok: res.ok,
      status: res.status ?? (res.ok ? 0 : 1),
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
    };
  };
}

describe('L1: Worktree Preparation & Cache Diagnostics (scripts/prepare-worktree.mjs)', () => {
  it('parses CLI options accurately and rejects unknown or incomplete flags', () => {
    expect(parsePrepareWorktreeArgs([])).toEqual({
      dryRun: false,
      skipInstall: false,
      json: false,
      help: false,
      cwd: '',
    });

    expect(
      parsePrepareWorktreeArgs(['--dry-run', '--json', '--cwd', '/tmp/wt-284']),
    ).toEqual({
      dryRun: true,
      skipInstall: false,
      json: true,
      help: false,
      cwd: '/tmp/wt-284',
    });

    expect(parsePrepareWorktreeArgs(['--check-only', '--cwd=/tmp/wt-alt'])).toEqual({
      dryRun: false,
      skipInstall: true,
      json: false,
      help: false,
      cwd: '/tmp/wt-alt',
    });

    expect(parsePrepareWorktreeArgs(['--help']).help).toBe(true);
    expect(() => parsePrepareWorktreeArgs(['--unknown'])).toThrow(/Unknown argument/);
    expect(() => parsePrepareWorktreeArgs(['--cwd'])).toThrow(/Missing value for --cwd/);
    expect(() => parsePrepareWorktreeArgs(['--cwd='])).toThrow(/Missing value for --cwd/);
  });

  it('parses Cargo config.toml [build] settings while ignoring comments and unrelated sections', () => {
    const sampleToml = `
# Global cargo config
[net]
retry = 3
rustc-wrapper = "should-ignore"

[build]
# rustc-wrapper = "commented-out"
rustc-wrapper = "sccache" # inline comment
target-dir = '/Users/dev/.cache/pulse-hub#shared-target'

[profile.release]
target-dir = "should-ignore-profile"
`;

    expect(parseCargoConfigBuildSettings(sampleToml)).toEqual({
      rustcWrapper: 'sccache',
      targetDir: '/Users/dev/.cache/pulse-hub#shared-target',
    });

    const dottedToml = `
build.rustc-wrapper = "C:\\\\tools\\\\sccache.exe"
build.target-dir = "D:\\\\cargo-target"
`;
    expect(parseCargoConfigBuildSettings(dottedToml)).toEqual({
      rustcWrapper: 'C:\\tools\\sccache.exe',
      targetDir: 'D:\\cargo-target',
    });
  });

  it('detects linked git worktree vs main checkout and node_modules presence', () => {
    const tmp = makeTempDir('pulse-hub-wt-state-');
    try {
      const worktreeDir = path.join(tmp, 'issue-284');
      fs.mkdirSync(worktreeDir, { recursive: true });
      fs.writeFileSync(
        path.join(worktreeDir, '.git'),
        'gitdir: /repo/.git/worktrees/issue-284\n',
        'utf8',
      );
      fs.writeFileSync(path.join(worktreeDir, 'package.json'), '{"name":"test"}\n', 'utf8');
      fs.writeFileSync(path.join(worktreeDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
      fs.writeFileSync(path.join(worktreeDir, 'Cargo.toml'), '[workspace]\n', 'utf8');

      const wtState = inspectWorktreeState(worktreeDir);
      expect(wtState.gitMode).toBe('worktree');
      expect(wtState.isWorktree).toBe(true);
      expect(wtState.gitDir).toBe('/repo/.git/worktrees/issue-284');
      expect(wtState.hasPackageJson).toBe(true);
      expect(wtState.hasPnpmLock).toBe(true);
      expect(wtState.hasNodeModules).toBe(false);
      expect(wtState.hasCargoToml).toBe(true);

      const mainDir = path.join(tmp, 'main');
      fs.mkdirSync(path.join(mainDir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(mainDir, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(mainDir, 'node_modules', '.modules.yaml'), 'layoutVersion: 5\n');

      const mainState = inspectWorktreeState(mainDir);
      expect(mainState.gitMode).toBe('main-checkout');
      expect(mainState.isWorktree).toBe(false);
      expect(mainState.hasNodeModules).toBe(true);
      expect(mainState.hasPnpmModulesManifest).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('diagnoses Rust cache configurations in read-only mode across sccache and CARGO_TARGET_DIR states', () => {
    const tmp = makeTempDir('pulse-hub-rust-cache-');
    try {
      const fakeHome = path.join(tmp, 'home');
      const cargoHome = path.join(fakeHome, '.cargo');
      const worktreeDir = path.join(tmp, 'wt');
      fs.mkdirSync(cargoHome, { recursive: true });
      fs.mkdirSync(worktreeDir, { recursive: true });

      const noSccache = createMockProbe({});
      const withSccache = createMockProbe({
        'sccache --version': { ok: true, stdout: 'sccache 0.10.0' },
      });

      // 1. Neither sccache nor CARGO_TARGET_DIR configured
      const unconfigured = inspectRustCache({
        cwd: worktreeDir,
        env: {},
        homeDir: fakeHome,
        commandProbe: noSccache,
      });
      expect(unconfigured.status).toBe('unconfigured');
      expect(unconfigured.sccacheActive).toBe(false);
      expect(unconfigured.recommendations.length).toBe(2);
      expect(fs.existsSync(path.join(cargoHome, 'config.toml'))).toBe(false);

      // 2. sccache installed on PATH but not wired to Cargo
      const installedOnly = inspectRustCache({
        cwd: worktreeDir,
        env: {},
        homeDir: fakeHome,
        commandProbe: withSccache,
      });
      expect(installedOnly.status).toBe('sccache-installed-unconfigured');
      expect(installedOnly.sccacheInstalled).toBe(true);
      expect(installedOnly.sccacheVersion).toBe('sccache 0.10.0');

      // 3. sccache configured via ~/.cargo/config.toml
      const userCargoConfig = path.join(cargoHome, 'config.toml');
      fs.writeFileSync(userCargoConfig, '[build]\nrustc-wrapper = "sccache"\n', 'utf8');
      const fromConfig = inspectRustCache({
        cwd: worktreeDir,
        env: {},
        homeDir: fakeHome,
        commandProbe: withSccache,
      });
      expect(fromConfig.status).toBe('sccache-active');
      expect(fromConfig.sccacheActive).toBe(true);
      expect(fromConfig.rustcWrapperSource).toBe(`cargo-config:${userCargoConfig}`);
      expect(fromConfig.recommendations).toEqual([]);

      // 4. rustc-wrapper points to sccache but binary is missing
      const missingBin = inspectRustCache({
        cwd: worktreeDir,
        env: {},
        homeDir: fakeHome,
        commandProbe: noSccache,
      });
      expect(missingBin.status).toBe('sccache-missing-binary');
      expect(missingBin.recommendations[0]).toContain('not found on PATH');

      // 5. Env CARGO_TARGET_DIR combined with sccache => both-active
      const both = inspectRustCache({
        cwd: worktreeDir,
        env: { CARGO_TARGET_DIR: '/shared/target' },
        homeDir: fakeHome,
        commandProbe: withSccache,
      });
      expect(both.status).toBe('both-active');
      expect(both.targetDir).toBe('/shared/target');
      expect(both.targetDirSource).toBe('env:CARGO_TARGET_DIR');

      // 6. Shared CARGO_TARGET_DIR alone (no sccache config)
      fs.rmSync(userCargoConfig);
      const sharedOnly = inspectRustCache({
        cwd: worktreeDir,
        env: { CARGO_TARGET_DIR: '/shared/target' },
        homeDir: fakeHome,
        commandProbe: noSccache,
      });
      expect(sharedOnly.status).toBe('shared-target-dir');
      expect(sharedOnly.recommendations[0]).toContain('CARGO_TARGET_DIR');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports --dry-run, --skip-install, --json, offline install execution, and failure fallback without touching global files', () => {
    const tmp = makeTempDir('pulse-hub-prepare-cli-');
    try {
      const fakeHome = path.join(tmp, 'home');
      const wtDir = path.join(tmp, 'issue-284-wt');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(wtDir, { recursive: true });
      fs.writeFileSync(path.join(wtDir, '.git'), 'gitdir: /main/.git/worktrees/issue-284\n', 'utf8');
      fs.writeFileSync(path.join(wtDir, 'package.json'), '{"name":"pulse-hub"}\n', 'utf8');
      fs.writeFileSync(path.join(wtDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');

      const probe = createMockProbe({
        'pnpm --version': { ok: true, stdout: '10.6.0' },
        'pnpm store path': { ok: true, stdout: '/Users/dev/.local/share/pnpm/store/v10' },
        'sccache --version': { ok: true, stdout: 'sccache 0.10.0' },
      });

      let runnerCalls = 0;
      let capturedCmd = '';
      let capturedArgs: string[] = [];
      const mockRunner: InstallRunner = (command, args, cwd) => {
        runnerCalls += 1;
        capturedCmd = command;
        capturedArgs = args;
        fs.mkdirSync(path.join(cwd, 'node_modules'), { recursive: true });
        return { exitCode: 0 };
      };

      // Dry-run does NOT invoke pnpm install and emits exact command
      const dryLogs: string[] = [];
      const dryRes = runPrepareWorktreeCli(['--dry-run', '--cwd', wtDir], {
        env: { RUSTC_WRAPPER: 'sccache' },
        homeDir: fakeHome,
        platform: 'darwin',
        commandProbe: probe,
        installRunner: mockRunner,
        log: (msg) => dryLogs.push(msg),
      });
      expect(dryRes.exitCode).toBe(0);
      expect(dryRes.installExecuted).toBe(false);
      expect(runnerCalls).toBe(0);
      expect(dryRes.report?.install.status).toBe('dry-run');
      expect(dryLogs.join('\n')).toContain('pnpm install --frozen-lockfile --prefer-offline');

      // JSON mode emits valid parseable JSON report
      const jsonLogs: string[] = [];
      const jsonRes = runPrepareWorktreeCli(['--skip-install', '--json', '--cwd', wtDir], {
        env: { RUSTC_WRAPPER: 'sccache' },
        homeDir: fakeHome,
        platform: 'darwin',
        commandProbe: probe,
        installRunner: mockRunner,
        log: (msg) => jsonLogs.push(msg),
      });
      expect(jsonRes.exitCode).toBe(0);
      const parsed = JSON.parse(jsonLogs.join('\n')) as PrepareWorktreeReport;
      expect(parsed.install.status).toBe('skipped');
      expect(parsed.rustCache.status).toBe('sccache-active');
      expect(parsed.pnpm.storePath).toBe('/Users/dev/.local/share/pnpm/store/v10');

      // Default mode runs pnpm install --frozen-lockfile --prefer-offline
      let tick = 1000;
      const runRes = runPrepareWorktreeCli(['--cwd', wtDir], {
        env: { RUSTC_WRAPPER: 'sccache' },
        homeDir: fakeHome,
        platform: 'darwin',
        commandProbe: probe,
        installRunner: mockRunner,
        now: () => {
          tick += 250;
          return tick;
        },
        log: () => {},
      });
      expect(runRes.exitCode).toBe(0);
      expect(runRes.installExecuted).toBe(true);
      expect(runnerCalls).toBe(1);
      expect(capturedCmd).toBe('pnpm');
      expect(capturedArgs).toEqual([...PNPM_OFFLINE_INSTALL_ARGS]);
      expect(runRes.report?.install.status).toBe('installed');
      expect(runRes.report?.install.durationMs).toBe(250);
      expect(runRes.report?.worktree.hasNodeModules).toBe(true);

      // Failed offline install surfaces fallback hint and propagates non-zero exit code
      const failLogs: string[] = [];
      const failRes = runPrepareWorktreeCli(['--cwd', wtDir], {
        env: {},
        homeDir: fakeHome,
        platform: 'darwin',
        commandProbe: probe,
        installRunner: () => ({ exitCode: 1 }),
        log: (msg) => failLogs.push(msg),
      });
      expect(failRes.exitCode).toBe(1);
      expect(failRes.report?.install.status).toBe('failed');
      expect(failLogs.join('\n')).toContain('pnpm install --frozen-lockfile');

      // Windows uses pnpm.cmd
      const winPnpm = inspectPnpmState({
        cwd: wtDir,
        env: {},
        platform: 'win32',
        commandProbe: createMockProbe({
          'pnpm.cmd --version': { ok: true, stdout: '10.6.0' },
          'pnpm.cmd store path': { ok: true, stdout: 'C:\\pnpm-store\\v10' },
        }),
      });
      expect(winPnpm.command).toBe('pnpm.cmd');
      expect(winPnpm.available).toBe(true);

      // Confirm read-only diagnostics never created ~/.cargo
      expect(fs.existsSync(path.join(fakeHome, '.cargo'))).toBe(false);

      // Smoke-check report formatter returns readable multi-line output
      const formatted = formatPrepareWorktreeReport(parsed);
      expect(formatted).toContain('[prepare-worktree] Rust cache status: sccache-active');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps AGENTS.md and CONTRIBUTING.md aligned on Fast Local Gate, CI 4-shard fallback, and worktree cache reuse', () => {
    const agentsMd = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    const contributingMd = fs.readFileSync(path.join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8');

    for (const [docName, content] of [
      ['AGENTS.md', agentsMd],
      ['CONTRIBUTING.md', contributingMd],
    ] as const) {
      expect(content, `${docName} should document Fast Local Gate`).toContain('Fast Local Gate');
      expect(content, `${docName} should document targeted browser test invocation`).toContain(
        'pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts',
      );
      expect(content, `${docName} should document targeted Rust crate test`).toContain(
        'cargo test -p <crate>',
      );
      expect(content, `${docName} should document offline pnpm install`).toContain(
        'pnpm install --frozen-lockfile --prefer-offline',
      );
      expect(content, `${docName} should document sccache reuse`).toContain('sccache');
      expect(content, `${docName} should document shared CARGO_TARGET_DIR`).toContain(
        'CARGO_TARGET_DIR',
      );
      expect(content, `${docName} should reference scripts/prepare-worktree.mjs`).toContain(
        'scripts/prepare-worktree.mjs',
      );
      expect(content, `${docName} should document 4-shard CI full regression`).toContain(
        '--shard=1/4..4/4',
      );
    }

    // AGENTS.md should no longer mandate running full serial `pnpm test:browser` locally before PR creation
    expect(agentsMd).not.toContain(
      'pnpm typecheck && pnpm lint && pnpm schema:check && pnpm test && pnpm test:browser && pnpm build',
    );
  });
});
