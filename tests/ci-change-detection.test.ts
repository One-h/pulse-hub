import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EMBEDDED_TAURI_WIDGET_IDS,
  ZERO_SHA,
  classifyChangedPaths,
  detectCiChangesFromGit,
  formatGithubOutputs,
  runDetectCiChangesCli,
  type GitRunner,
} from '../scripts/detect-ci-changes.mjs';
import {
  BROWSER_TEST_WEIGHTS_MS,
  DEFAULT_BROWSER_TEST_WEIGHT_MS,
  computeBalancedBrowserShards,
  discoverBrowserTestFiles,
  getBrowserShardPlan,
  parseShardSpec,
  runBrowserShardCli,
} from '../scripts/run-browser-shard.mjs';
import { asObject, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/ci.yml');
const BOOTSTRAP_RS_PATH = path.join(REPO_ROOT, 'src-tauri/src/bootstrap.rs');

interface MockCommit {
  sha: string;
  parents?: string[];
  files: Record<string, string>;
}

function createMockGitRunner(commits: MockCommit[]): GitRunner {
  const bySha = new Map(commits.map((c) => [c.sha, c]));

  const ancestors = (sha: string): Set<string> => {
    const visited = new Set<string>();
    const queue = [sha];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (visited.has(curr) || !bySha.has(curr)) continue;
      visited.add(curr);
      for (const parent of bySha.get(curr)?.parents ?? []) {
        queue.push(parent);
      }
    }
    return visited;
  };

  const findMergeBase = (a: string, b: string): string | null => {
    const ancA = ancestors(a);
    const queue = [b];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (seen.has(curr)) continue;
      seen.add(curr);
      if (ancA.has(curr)) return curr;
      for (const parent of bySha.get(curr)?.parents ?? []) {
        queue.push(parent);
      }
    }
    return null;
  };

  return (args) => {
    if (args[0] === 'cat-file' && args[1] === '-e') {
      const sha = args[2].replace(/\^\{commit\}$/, '');
      if (!bySha.has(sha)) throw new Error(`missing commit ${sha}`);
      return '';
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      if (!ancestors(args[3]).has(args[2])) throw new Error('not ancestor');
      return '';
    }
    if (args[0] === 'merge-base') {
      const mb = findMergeBase(args[1], args[2]);
      if (!mb) throw new Error('no merge-base');
      return `${mb}\n`;
    }
    const diffIdx = args.indexOf('diff');
    if (diffIdx >= 0 && args.includes('--name-only')) {
      const baseSha = args[args.length - 2];
      const headSha = args[args.length - 1];
      const baseFiles = bySha.get(baseSha)?.files ?? {};
      const headFiles = bySha.get(headSha)?.files ?? {};
      const allKeys = new Set([...Object.keys(baseFiles), ...Object.keys(headFiles)]);
      return [...allKeys]
        .filter((k) => baseFiles[k] !== headFiles[k])
        .sort()
        .join('\n');
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };
}

describe('L1: Deterministic CI Path Change Detection (Issue #214)', () => {
  it('routes pure frontend changes (src/** + tests/**) strictly to web & browser without triggering Rust or Tauri builds', () => {
    const res = classifyChangedPaths([
      'src/components/acp/AcpSessionCard.tsx',
      'src/hooks/acp/useAcpTimeline.ts',
      'tests/acp-timeline-scroll-bottom.test.ts',
      'tests/browser/acp-timeline-scroll-bottom.test.ts',
    ]);
    expect({
      rust: res.rust,
      tauri_build: res.tauri_build,
      web: res.web,
      browser: res.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: true,
      browser: true,
    });
  });

  it('routes pure Tier-1 unit tests (tests/*.test.ts) strictly to web without triggering browser, Rust, or Tauri builds', () => {
    const res = classifyChangedPaths(['tests/ci-change-detection.test.ts', 'vitest.config.ts']);
    expect({
      rust: res.rust,
      tauri_build: res.tauri_build,
      web: res.web,
      browser: res.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: true,
      browser: false,
    });
  });

  it('routes pure Rust source changes (crates/*/src/**, src-tauri/**, Cargo.toml/Cargo.lock) to rust & tauri_build only', () => {
    for (const file of [
      'crates/core-bus/src/proxy.rs',
      'crates/agent-workspace/Cargo.toml',
      'src-tauri/src/bootstrap.rs',
      'Cargo.toml',
      'Cargo.lock',
      'rust-toolchain.toml',
      '.cargo/config.toml',
    ]) {
      const res = classifyChangedPaths([file]);
      expect(
        { rust: res.rust, tauri_build: res.tauri_build, web: res.web, browser: res.browser },
        `expected rust+tauri_build only for ${file}`,
      ).toEqual({
        rust: true,
        tauri_build: true,
        web: false,
        browser: false,
      });
    }
  });

  it('routes pure Rust integration tests (crates/*/tests/**) to rust only, skipping macos/windows tauri_build', () => {
    const res = classifyChangedPaths([
      'crates/agent-workspace/tests/mcp_acp_tools.rs',
      'crates/agent-workspace/tests/common/mod.rs',
      'crates/core-bus/tests/store_tests.rs',
      'crates/widget-pkg/tests/artifact_manifest.rs',
    ]);
    expect({
      rust: res.rust,
      tauri_build: res.tauri_build,
      web: res.web,
      browser: res.browser,
    }).toEqual({
      rust: true,
      tauri_build: false,
      web: false,
      browser: false,
    });
  });

  it('routes shared cross-boundary fixtures/** edits to both rust-check and web-check (skipping tauri_build and browser)', () => {
    const res = classifyChangedPaths([
      'fixtures/rich-blocks/canonical-blocks.json',
      'fixtures/geometry/rendered-boxes.json',
    ]);
    expect({
      rust: res.rust,
      tauri_build: res.tauri_build,
      web: res.web,
      browser: res.browser,
    }).toEqual({
      rust: true,
      tauri_build: false,
      web: true,
      browser: false,
    });
  });

  it('ignores pure documentation and Markdown edits everywhere (all four outputs false)', () => {
    const res = classifyChangedPaths([
      'README.md',
      'AGENTS.md',
      'CONTRIBUTING.md',
      'docs/ui-copy-guidelines.md',
      'docs/architecture.svg',
      'crates/README.md',
      'crates/core-bus/README.md',
      'src/README.md',
      'src-tauri/README.md',
      'tests/browser/README.md',
      'widgets/com.pulsehub.pulse-radar/README.md',
      '.github/workflows/README.md',
    ]);
    expect({
      rust: res.rust,
      tauri_build: res.tauri_build,
      web: res.web,
      browser: res.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: false,
      browser: false,
    });
    expect(res.ignoredMarkdown.length).toBe(11);
  });

  it('handles widgets/** accurately: showcase widgets trigger rust + web + browser (not tauri_build); embedded starter widgets trigger all four', () => {
    // Non-embedded showcase widget: validated by widget-pkg tests (rust), bundled by builtinCatalog.ts (web),
    // and rendered in browser smoke tests (browser), while NOT compiled into src-tauri/src/bootstrap.rs (tauri_build=false).
    const showcase = classifyChangedPaths([
      'widgets/com.pulsehub.github-dev-watcher/manifest.json',
      'widgets/com.pulsehub.github-dev-watcher/logic.js',
    ]);
    expect({
      rust: showcase.rust,
      tauri_build: showcase.tauri_build,
      web: showcase.web,
      browser: showcase.browser,
    }).toEqual({
      rust: true,
      tauri_build: false,
      web: true,
      browser: true,
    });

    // Verify EMBEDDED_TAURI_WIDGET_IDS stays strictly synced with src-tauri/src/bootstrap.rs
    const bootstrapSource = fs.readFileSync(BOOTSTRAP_RS_PATH, 'utf8');
    const embeddedInBootstrap = new Set<string>();
    const includeRegex = /include_str!\(\s*"\.\.\/\.\.\/widgets\/([^/]+)\//g;
    let m = includeRegex.exec(bootstrapSource);
    while (m) {
      embeddedInBootstrap.add(m[1]);
      m = includeRegex.exec(bootstrapSource);
    }
    expect([...EMBEDDED_TAURI_WIDGET_IDS].sort()).toEqual([...embeddedInBootstrap].sort());

    for (const widgetId of embeddedInBootstrap) {
      const embedded = classifyChangedPaths([`widgets/${widgetId}/logic.js`]);
      expect(
        {
          rust: embedded.rust,
          tauri_build: embedded.tauri_build,
          web: embedded.web,
          browser: embedded.browser,
        },
        `embedded starter widget ${widgetId}`,
      ).toEqual({
        rust: true,
        tauri_build: true,
        web: true,
        browser: true,
      });
    }
  });

  it('triggers all four jobs only on ci.yml / .github/actions/** / detect-ci-changes.mjs and avoids amplifying unrelated workflows', () => {
    for (const infraFile of [
      '.github/workflows/ci.yml',
      '.github/actions/custom-step/action.yml',
      'scripts/detect-ci-changes.mjs',
    ]) {
      const res = classifyChangedPaths([infraFile]);
      expect(
        { rust: res.rust, tauri_build: res.tauri_build, web: res.web, browser: res.browser },
        `CI infra file ${infraFile}`,
      ).toEqual({
        rust: true,
        tauri_build: true,
        web: true,
        browser: true,
      });
    }

    // Unrelated workflows must NOT amplify into full CI
    const unrelatedWorkflows = classifyChangedPaths([
      '.github/workflows/release.yml',
      '.github/workflows/release-cache-warm.yml',
    ]);
    expect({
      rust: unrelatedWorkflows.rust,
      tauri_build: unrelatedWorkflows.tauri_build,
      web: unrelatedWorkflows.web,
      browser: unrelatedWorkflows.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: false,
      browser: false,
    });

    // Browser shard runner affects web + browser (not rust or tauri_build)
    const shardRunner = classifyChangedPaths(['scripts/run-browser-shard.mjs']);
    expect({
      rust: shardRunner.rust,
      tauri_build: shardRunner.tauri_build,
      web: shardRunner.web,
      browser: shardRunner.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: true,
      browser: true,
    });
  });

  it('supports pull_request merge-base diffs, push ranges, fail-safe fallbacks, and GITHUB_OUTPUT CLI writing', () => {
    const baseMain = '1111111111111111111111111111111111111111';
    const newerMain = '2222222222222222222222222222222222222222';
    const prHead = '3333333333333333333333333333333333333333';
    const forcePushBase = '4444444444444444444444444444444444444444';

    const mockGit = createMockGitRunner([
      {
        sha: baseMain,
        files: {
          'src/App.tsx': 'v1',
          'crates/core-bus/src/lib.rs': 'v1',
          'README.md': 'v1',
        },
      },
      {
        // Unrelated Rust commit merged on main after PR branched
        sha: newerMain,
        parents: [baseMain],
        files: {
          'src/App.tsx': 'v1',
          'crates/core-bus/src/lib.rs': 'v2-on-main',
          'README.md': 'v1',
        },
      },
      {
        // PR only touches src/App.tsx (branched off baseMain)
        sha: prHead,
        parents: [baseMain],
        files: {
          'src/App.tsx': 'v2-on-pr',
          'crates/core-bus/src/lib.rs': 'v1',
          'README.md': 'v1',
        },
      },
      {
        sha: forcePushBase,
        parents: [baseMain],
        files: {
          'src/App.tsx': 'v1',
          'crates/core-bus/src/lib.rs': 'v1',
          'README.md': 'v2-diverged',
        },
      },
    ]);

    // pull_request diff uses merge-base(newerMain, prHead) == baseMain -> ignores Rust change on newerMain!
    const prRes = detectCiChangesFromGit({
      eventName: 'pull_request',
      baseSha: newerMain,
      headSha: prHead,
      gitRunner: mockGit,
    });
    expect(prRes.fallback).toBe(false);
    expect(prRes.changedFiles).toEqual(['src/App.tsx']);
    expect({
      rust: prRes.rust,
      tauri_build: prRes.tauri_build,
      web: prRes.web,
      browser: prRes.browser,
    }).toEqual({
      rust: false,
      tauri_build: false,
      web: true,
      browser: true,
    });

    // push fast-forward diff sees Rust commit on main
    const pushRes = detectCiChangesFromGit({
      eventName: 'push',
      baseSha: baseMain,
      headSha: newerMain,
      gitRunner: mockGit,
    });
    expect(pushRes.fallback).toBe(false);
    expect(pushRes.changedFiles).toEqual(['crates/core-bus/src/lib.rs']);
    expect({
      rust: pushRes.rust,
      tauri_build: pushRes.tauri_build,
      web: pushRes.web,
      browser: pushRes.browser,
    }).toEqual({
      rust: true,
      tauri_build: true,
      web: false,
      browser: false,
    });

    // Fail-safe fallbacks: initial push (ZERO_SHA), force-push (diverged), missing SHA, identical SHA, unknown event, git error
    const fallbackCases = [
      { eventName: 'push', baseSha: ZERO_SHA, headSha: newerMain, gitRunner: mockGit },
      { eventName: 'push', baseSha: forcePushBase, headSha: newerMain, gitRunner: mockGit },
      {
        eventName: 'push',
        baseSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        headSha: newerMain,
        gitRunner: mockGit,
      },
      { eventName: 'push', baseSha: newerMain, headSha: newerMain, gitRunner: mockGit },
      { eventName: 'workflow_dispatch', baseSha: baseMain, headSha: newerMain, gitRunner: mockGit },
      {
        eventName: 'pull_request',
        baseSha: newerMain,
        headSha: prHead,
        gitRunner: ((args) => {
          if (args[0] === 'cat-file') return '';
          if (args[0] === 'merge-base') return `${baseMain}\n`;
          throw new Error('simulated git diff crash');
        }) as GitRunner,
      },
    ];

    for (const cfg of fallbackCases) {
      const fallbackRes = detectCiChangesFromGit(cfg);
      expect(fallbackRes.fallback).toBe(true);
      expect({
        rust: fallbackRes.rust,
        tauri_build: fallbackRes.tauri_build,
        web: fallbackRes.web,
        browser: fallbackRes.browser,
      }).toEqual({
        rust: true,
        tauri_build: true,
        web: true,
        browser: true,
      });
    }

    // CLI writes exact GITHUB_OUTPUT lines
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-ci-detect-'));
    try {
      const outputFile = path.join(tmpDir, 'github-output.txt');
      runDetectCiChangesCli(
        [
          '--event',
          'pull_request',
          '--base',
          newerMain,
          '--head',
          prHead,
          '--github-output',
          outputFile,
        ],
        tmpDir,
        mockGit,
      );
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        formatGithubOutputs({ rust: false, tauri_build: false, web: true, browser: true }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('L1: CI Workflow Structure & Timeouts (Issue #214)', () => {
  it('runs security checks on every diff and aggregates every job even after failure', () => {
    const workflow = parseWorkflowYaml(fs.readFileSync(CI_WORKFLOW_PATH, 'utf8'));
    const jobs = asObject(workflow.jobs, 'ci.jobs');
    const changes = asObject(jobs.changes, 'changes');
    const outputs = asObject(changes.outputs, 'outputs');
    expect(outputs.AUTO_MERGE_RISK).toBe('${{ steps.risk.outputs.AUTO_MERGE_RISK }}');
    expect(outputs.AUTO_MERGE_REASONS).toBe('${{ steps.risk.outputs.AUTO_MERGE_REASONS }}');
    expect(getSteps(changes, 'changes').find(step => step.id === 'risk')?.run)
      .toContain('node scripts/classify-diff.mjs');
    const scan = asObject(jobs['semgrep-check'], 'semgrep-check');
    expect(scan.if).toBeUndefined();
    expect(getSteps(scan, 'semgrep-check').some(step => step.run === 'bash scripts/check-semgrep.sh')).toBe(true);
    const gate = asObject(jobs['ci-gate'], 'ci-gate');
    expect(gate.if).toBe('always()');
    expect(gate.needs).toEqual(['changes', 'rust-check', 'web-check', 'browser-smoke',
      'build-matrix', 'docs-check', 'semgrep-check']);
  });

  it('only allows path-filtered jobs to skip the CI gate', () => {
    const workflow = parseWorkflowYaml(fs.readFileSync(CI_WORKFLOW_PATH, 'utf8'));
    const jobs = asObject(workflow.jobs, 'ci.jobs');
    const gate = asObject(jobs['ci-gate'], 'ci-gate');
    const script = getSteps(gate, 'ci-gate')[0].run;
    if (!script) throw new Error('Missing ci-gate script');
    const required = ['changes', 'docs-check', 'semgrep-check'];
    const optional = ['rust-check', 'web-check', 'browser-smoke', 'build-matrix'];
    const outputs = {
      AUTO_MERGE_RISK: 'high', rust: 'false', web: 'false', browser: 'false', tauri_build: 'false',
    };
    const check = (job?: string, result = 'skipped') => {
      const needs = Object.fromEntries([...required, ...optional].map(name => [
        name, { result: name === job ? result : 'success', outputs: name === 'changes' ? outputs : {} },
      ]));
      const run = spawnSync('bash', ['-e', '-c', script], {
        env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs) },
        encoding: 'utf8',
      });
      if (run.error) throw run.error;
      expect(run.stderr).toBe('');
      return run.status;
    };
    expect(check()).toBe(0);
    for (const job of [...required, ...optional]) {
      expect(check(job), job).toBe(required.includes(job) ? 1 : 0);
      expect(check(job, 'failure'), job).toBe(1);
      expect(check(job, 'cancelled'), job).toBe(1);
    }
  });

  it('removes dorny/paths-filter, uses scripts/detect-ci-changes.mjs, and sets timeout-minutes across jobs', () => {
    const rawYaml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
    expect(rawYaml).not.toContain('dorny/paths-filter');

    const ciWorkflow = parseWorkflowYaml(rawYaml);
    const jobs = asObject(ciWorkflow.jobs, 'ci.jobs');

    const changesJob = asObject(jobs.changes, 'ci.jobs.changes');
    expect(changesJob['timeout-minutes']).toBe(5);
    const changesSteps = getSteps(changesJob, 'ci.jobs.changes');
    const checkoutStep = changesSteps.find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkoutStep?.if).toBeUndefined();
    expect(checkoutStep?.with?.['fetch-depth']).toBe(0);

    const detectStep = changesSteps.find((s) => s.run?.includes('scripts/detect-ci-changes.mjs'));
    expect(detectStep?.id).toBe('filter');

    const rustCheckJob = asObject(jobs['rust-check'], 'ci.jobs.rust-check');
    expect(rustCheckJob['timeout-minutes']).toBe(15);

    const webCheckJob = asObject(jobs['web-check'], 'ci.jobs.web-check');
    expect(webCheckJob['timeout-minutes']).toBe(15);

    const browserJob = asObject(jobs['browser-smoke'], 'ci.jobs.browser-smoke');
    expect(browserJob['timeout-minutes']).toBe(10);

    const buildMatrixJob = asObject(jobs['build-matrix'], 'ci.jobs.build-matrix');
    expect(buildMatrixJob['timeout-minutes']).toBe(15);
  });
});

describe('L1: Balanced Browser Smoke Test Sharding (scripts/run-browser-shard.mjs)', () => {
  it('partitions every real tests/browser/**/*.test.ts file across 4 shards with zero omissions, zero duplicates, and balanced weights', () => {
    const discovered = discoverBrowserTestFiles(REPO_ROOT);
    expect(discovered.length).toBeGreaterThanOrEqual(40);

    const shards = computeBalancedBrowserShards(discovered, 4);
    expect(shards).toHaveLength(4);

    const union: string[] = [];
    const seen = new Set<string>();
    for (const shard of shards) {
      expect(shard.files.length).toBeGreaterThan(0);
      for (const file of shard.files) {
        expect(seen.has(file), `duplicate file ${file} across shards`).toBe(false);
        seen.add(file);
        union.push(file);
      }
    }

    expect(union.sort()).toEqual([...discovered].sort());

    // The 3 heaviest suites must land on 3 distinct shards so tail latency is eliminated
    const shardOf = (target: string) => shards.find((s) => s.files.includes(target))?.shardIndex;
    const heavyShards = new Set([
      shardOf('tests/browser/acp-session-cards.test.ts'),
      shardOf('tests/browser/pulse-beam.test.ts'),
      shardOf('tests/browser/notification-rules.test.ts'),
    ]);
    expect(heavyShards.size).toBe(3);

    // Predicted shard loads should be tightly balanced around the mean
    const totalsSec = shards.map((s) => s.totalWeightMs / 1000);
    const meanSec = totalsSec.reduce((sum, sec) => sum + sec, 0) / totalsSec.length;
    const maxSec = Math.max(...totalsSec);
    const minSec = Math.min(...totalsSec);
    expect(maxSec).toBeLessThan(meanSec + 10);
    expect(maxSec - minSec).toBeLessThan(10);
  });

  it('auto-discovers newly added unknown browser test files (including nested dirs) and distributes them deterministically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-browser-shards-'));
    try {
      const browserDir = path.join(tmpDir, 'tests/browser');
      const nestedDir = path.join(browserDir, 'nested');
      fs.mkdirSync(nestedDir, { recursive: true });

      const sampleFiles = [
        'tests/browser/acp-session-cards.test.ts',
        'tests/browser/pulse-beam.test.ts',
        'tests/browser/notification-rules.test.ts',
        'tests/browser/brand-new-unknown-feature.test.ts',
        'tests/browser/nested/deep-unknown-smoke.test.ts',
      ];
      for (const rel of sampleFiles) {
        fs.writeFileSync(path.join(tmpDir, rel), '// stub\n', 'utf8');
      }
      // Non-test helper file must be ignored
      fs.writeFileSync(path.join(browserDir, 'README.md'), '# docs\n', 'utf8');
      fs.writeFileSync(path.join(browserDir, 'helper.ts'), 'export {};\n', 'utf8');

      const plan = getBrowserShardPlan({ rootDir: tmpDir, shardIndex: 4, totalShards: 4 });
      expect(plan.allFiles).toEqual([...sampleFiles].sort());

      const allAssigned = plan.shards.flatMap((s) => s.files).sort();
      expect(allAssigned).toEqual([...sampleFiles].sort());
      expect(new Set(allAssigned).size).toBe(sampleFiles.length);

      // Unknown files receive DEFAULT_BROWSER_TEST_WEIGHT_MS and are not lost
      const unknownShard = plan.shards.find((s) =>
        s.files.includes('tests/browser/brand-new-unknown-feature.test.ts'),
      );
      expect(unknownShard?.weightsByFile['tests/browser/brand-new-unknown-feature.test.ts']).toBe(
        DEFAULT_BROWSER_TEST_WEIGHT_MS,
      );
      const nestedShard = plan.shards.find((s) =>
        s.files.includes('tests/browser/nested/deep-unknown-smoke.test.ts'),
      );
      expect(nestedShard?.weightsByFile['tests/browser/nested/deep-unknown-smoke.test.ts']).toBe(
        DEFAULT_BROWSER_TEST_WEIGHT_MS,
      );

      // Determinism regardless of input permutation
      const forward = computeBalancedBrowserShards(sampleFiles, 4, BROWSER_TEST_WEIGHTS_MS);
      const reversed = computeBalancedBrowserShards(
        [...sampleFiles].reverse(),
        4,
        BROWSER_TEST_WEIGHTS_MS,
      );
      expect(reversed).toEqual(forward);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates shard specs and invokes vitest runner with exact shard file arguments via CLI', () => {
    expect(parseShardSpec('1/4')).toEqual({ shardIndex: 1, totalShards: 4 });
    expect(parseShardSpec('4/4')).toEqual({ shardIndex: 4, totalShards: 4 });
    expect(() => parseShardSpec('0/4')).toThrow();
    expect(() => parseShardSpec('5/4')).toThrow();
    expect(() => parseShardSpec('1/0')).toThrow();
    expect(() => parseShardSpec('invalid')).toThrow();

    const invokedCalls: Array<{ args: string[]; cwd: string }> = [];
    const { exitCode, plan } = runBrowserShardCli(
      ['--shard=2/4'],
      REPO_ROOT,
      (args, cwd) => {
        invokedCalls.push({ args, cwd });
        return 0;
      },
    );

    expect(exitCode).toBe(0);
    expect(invokedCalls).toHaveLength(1);
    expect(invokedCalls[0].cwd).toBe(REPO_ROOT);
    expect(invokedCalls[0].args.slice(0, 3)).toEqual([
      'run',
      '--config',
      'vitest.browser.config.ts',
    ]);
    expect(invokedCalls[0].args.slice(3)).toEqual(plan.selected.files);

    // --dry-run does not invoke vitest
    const dryRunCalls: string[][] = [];
    const dryRes = runBrowserShardCli(['--shard=1/4', '--dry-run'], REPO_ROOT, (args) => {
      dryRunCalls.push(args);
      return 0;
    });
    expect(dryRes.exitCode).toBe(0);
    expect(dryRunCalls).toHaveLength(0);
  });
});
