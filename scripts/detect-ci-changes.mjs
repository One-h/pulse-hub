import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ZERO_SHA = '0000000000000000000000000000000000000000';

/**
 * Starter widgets embedded at compile time via `include_str!` in `src-tauri/src/bootstrap.rs`.
 * Keep in sync with `src-tauri/src/bootstrap.rs` (verified by unit tests).
 */
export const EMBEDDED_TAURI_WIDGET_IDS = Object.freeze([
  'com.pulsehub.git-status',
  'com.pulsehub.pulse-radar',
  'com.pulsehub.service-metrics',
]);

export const CI_OUTPUT_KEYS = Object.freeze(['rust', 'tauri_build', 'web', 'browser']);

const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export function normalizeRepoPath(filePath) {
  return String(filePath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

export function isMarkdownPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  return normalized.length > 0 && /\.md$/i.test(normalized);
}

function isCiWorkflowInfraPath(p) {
  return (
    p === '.github/workflows/ci.yml' ||
    p.startsWith('.github/actions/') ||
    p === 'scripts/detect-ci-changes.mjs'
  );
}

function isRustToolchainOrCargoRoot(p) {
  return (
    p === 'Cargo.toml' ||
    p === 'Cargo.lock' ||
    /^rust-toolchain(\.[^/]+)?$/.test(p) ||
    p.startsWith('.cargo/')
  );
}

function isRustIntegrationTestPath(p) {
  return /^crates\/[^/]+\/tests\//.test(p);
}

function isEmbeddedTauriWidgetPath(p) {
  return EMBEDDED_TAURI_WIDGET_IDS.some((widgetId) => p.startsWith(`widgets/${widgetId}/`));
}

function isRustPath(p) {
  return (
    isCiWorkflowInfraPath(p) ||
    isRustToolchainOrCargoRoot(p) ||
    p.startsWith('crates/') ||
    p.startsWith('src-tauri/') ||
    p.startsWith('widgets/') ||
    p.startsWith('fixtures/')
  );
}

function isTauriBuildPath(p) {
  return (
    isCiWorkflowInfraPath(p) ||
    isRustToolchainOrCargoRoot(p) ||
    (p.startsWith('crates/') && !isRustIntegrationTestPath(p)) ||
    p.startsWith('src-tauri/') ||
    isEmbeddedTauriWidgetPath(p)
  );
}

function isSharedFrontendConfigPath(p) {
  return (
    p === 'package.json' ||
    p === 'pnpm-lock.yaml' ||
    p === 'index.html' ||
    /^tsconfig(\.[^/]+)?\.json$/.test(p) ||
    /^vite\.config\.[^/]+$/.test(p)
  );
}

function isContractSourcePath(p) {
  return (
    p.startsWith('crates/hub-contracts/') ||
    p.startsWith('crates/schema-export/') ||
    p === 'crates/widget-pkg/Cargo.toml' ||
    p.startsWith('crates/widget-pkg/src/')
  );
}

function isWebPath(p) {
  return (
    isCiWorkflowInfraPath(p) ||
    isSharedFrontendConfigPath(p) ||
    isContractSourcePath(p) ||
    /^eslint\.config\.[^/]+$/.test(p) ||
    /^vitest(\.[^/]+)?\.config\.[^/]+$/.test(p) ||
    p.startsWith('src/') ||
    p.startsWith('tests/') ||
    p.startsWith('scripts/') ||
    p.startsWith('schemas/') ||
    p.startsWith('widgets/') ||
    p.startsWith('fixtures/')
  );
}

function isBrowserPath(p) {
  return (
    isCiWorkflowInfraPath(p) ||
    p === 'scripts/run-browser-shard.mjs' ||
    isSharedFrontendConfigPath(p) ||
    /^vitest\.browser\.config\.[^/]+$/.test(p) ||
    p.startsWith('src/') ||
    p.startsWith('tests/browser/') ||
    p.startsWith('tests/helpers/') ||
    p.startsWith('widgets/')
  );
}

/**
 * Pure deterministic path classifier for `.github/workflows/ci.yml`.
 * Excludes all Markdown (`**\/*.md`) before evaluating target matchers so documentation edits
 * never trigger build or test jobs.
 */
export function classifyChangedPaths(changedFiles) {
  const matched = {
    rust: [],
    tauri_build: [],
    web: [],
    browser: [],
  };
  const ignoredMarkdown = [];
  const seen = new Set();

  for (const rawFile of changedFiles ?? []) {
    const p = normalizeRepoPath(rawFile);
    if (!p || seen.has(p)) {
      continue;
    }
    seen.add(p);

    if (isMarkdownPath(p)) {
      ignoredMarkdown.push(p);
      continue;
    }

    if (isRustPath(p)) matched.rust.push(p);
    if (isTauriBuildPath(p)) matched.tauri_build.push(p);
    if (isWebPath(p)) matched.web.push(p);
    if (isBrowserPath(p)) matched.browser.push(p);
  }

  return {
    rust: matched.rust.length > 0,
    tauri_build: matched.tauri_build.length > 0,
    web: matched.web.length > 0,
    browser: matched.browser.length > 0,
    matched,
    ignoredMarkdown,
  };
}

function createFallbackAllTrue(reason) {
  return {
    rust: true,
    tauri_build: true,
    web: true,
    browser: true,
    fallback: true,
    reason,
    changedFiles: [],
    matched: {
      rust: [],
      tauri_build: [],
      web: [],
      browser: [],
    },
    ignoredMarkdown: [],
  };
}

function defaultRunGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitCommitExists(sha, cwd, gitRunner) {
  try {
    gitRunner(['cat-file', '-e', `${sha}^{commit}`], cwd);
    return true;
  } catch {
    return false;
  }
}

function gitIsAncestor(ancestorSha, descendantSha, cwd, gitRunner) {
  try {
    gitRunner(['merge-base', '--is-ancestor', ancestorSha, descendantSha], cwd);
    return true;
  } catch {
    return false;
  }
}

function parseChangedFilesOutput(rawOutput) {
  const seen = new Set();
  const files = [];
  for (const line of String(rawOutput ?? '').split(/\r?\n/)) {
    const normalized = normalizeRepoPath(line);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      files.push(normalized);
    }
  }
  return files;
}

/**
 * Determine CI job flags from git history for `pull_request` and `push` events.
 * Fail-safe: degrades to all `true` on initial push (zero SHA), force-push (non-fast-forward),
 * shallow clones / missing commits, unknown events, or unexpected git errors.
 */
export function detectCiChangesFromGit({
  eventName,
  baseSha = '',
  headSha = 'HEAD',
  cwd = process.cwd(),
  gitRunner = defaultRunGit,
}) {
  if (eventName !== 'pull_request' && eventName !== 'push') {
    return createFallbackAllTrue(
      `Event "${eventName || 'unknown'}" is not pull_request/push; defaulting all CI checks to true.`,
    );
  }

  const trimmedBase = String(baseSha ?? '').trim();
  const trimmedHead = String(headSha ?? '').trim() || 'HEAD';

  if (!trimmedBase || trimmedBase === ZERO_SHA) {
    return createFallbackAllTrue(
      'Base SHA is missing or zero (initial branch push); defaulting all CI checks to true.',
    );
  }

  if (trimmedBase === trimmedHead) {
    return createFallbackAllTrue(
      'Base and head SHAs are identical; defaulting all CI checks to true.',
    );
  }

  if (!gitCommitExists(trimmedBase, cwd, gitRunner) || !gitCommitExists(trimmedHead, cwd, gitRunner)) {
    return createFallbackAllTrue(
      'Base or head commit is unavailable in local git history (shallow clone or rewritten history); defaulting all CI checks to true.',
    );
  }

  let diffBaseSha = trimmedBase;

  if (eventName === 'push') {
    if (!gitIsAncestor(trimmedBase, trimmedHead, cwd, gitRunner)) {
      return createFallbackAllTrue(
        'Non-fast-forward push (force-push) detected; defaulting all CI checks to true.',
      );
    }
  } else {
    try {
      const mergeBase = String(gitRunner(['merge-base', trimmedBase, trimmedHead], cwd)).trim();
      if (!mergeBase) {
        return createFallbackAllTrue(
          'Empty merge-base between PR base and head; defaulting all CI checks to true.',
        );
      }
      diffBaseSha = mergeBase;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return createFallbackAllTrue(
        `Failed to resolve PR merge-base (${detail}); defaulting all CI checks to true.`,
      );
    }
  }

  let diffOutput;
  try {
    diffOutput = gitRunner(
      ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', diffBaseSha, trimmedHead],
      cwd,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return createFallbackAllTrue(
      `Failed to compute git diff (${detail}); defaulting all CI checks to true.`,
    );
  }

  const changedFiles = parseChangedFilesOutput(diffOutput);
  const classified = classifyChangedPaths(changedFiles);

  return {
    ...classified,
    fallback: false,
    reason: `Evaluated ${changedFiles.length} changed file(s) for ${eventName} (${diffBaseSha.slice(0, 7)}..${trimmedHead.slice(0, 7)}).`,
    changedFiles,
  };
}

function parseCliArgs(argv) {
  const opts = {
    event: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? 'push',
    base: process.env.BASE_SHA ?? '',
    head: process.env.HEAD_SHA ?? 'HEAD',
    githubOutput: process.env.GITHUB_OUTPUT ?? '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--event') opts.event = argv[++i] ?? '';
    else if (arg === '--base') opts.base = argv[++i] ?? '';
    else if (arg === '--head') opts.head = argv[++i] ?? 'HEAD';
    else if (arg === '--github-output') opts.githubOutput = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function formatGithubOutputs(result) {
  return CI_OUTPUT_KEYS.map((key) => `${key}=${result[key] ? 'true' : 'false'}`).join('\n') + '\n';
}

export function runDetectCiChangesCli(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  gitRunner = defaultRunGit,
) {
  const opts = parseCliArgs(argv);
  const result = detectCiChangesFromGit({
    eventName: opts.event,
    baseSha: opts.base,
    headSha: opts.head,
    cwd,
    gitRunner,
  });

  if (opts.githubOutput) {
    fs.appendFileSync(opts.githubOutput, formatGithubOutputs(result), 'utf8');
  }

  console.log(`[detect-ci-changes] ${result.reason}`);
  console.log(
    `[detect-ci-changes] outputs: rust=${result.rust} tauri_build=${result.tauri_build} web=${result.web} browser=${result.browser}`,
  );
  if (!result.fallback) {
    for (const key of CI_OUTPUT_KEYS) {
      const files = result.matched[key];
      if (files.length > 0) {
        const preview = files.slice(0, 10).join(', ');
        const suffix = files.length > 10 ? ` (+${files.length - 10} more)` : '';
        console.log(`[detect-ci-changes]   ${key} matched (${files.length}): ${preview}${suffix}`);
      }
    }
    if (result.ignoredMarkdown.length > 0) {
      console.log(
        `[detect-ci-changes]   ignored markdown (${result.ignoredMarkdown.length}): ${result.ignoredMarkdown.slice(0, 10).join(', ')}`,
      );
    }
  }

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runDetectCiChangesCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
