import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RELEASE_COMMIT_TITLE_REGEX = /^chore\(release\):/;
export const ZERO_SHA = '0000000000000000000000000000000000000000';

const ALWAYS_WARM_FILES = new Set([
  '.github/workflows/release-cache-warm.yml',
  'scripts/check-release-cache-warm.mjs',
  'pnpm-lock.yaml',
]);

const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

function normalizeLineEndings(text) {
  return String(text).replace(/\r\n/g, '\n');
}

/**
 * Normalize a Cargo.toml file so that ONLY `version = "..."` inside `[package]` or
 * `[workspace.package]` is masked out. Any change to dependencies, features, profiles,
 * workspace members, or other sections remains visible and triggers a cache warm.
 */
export function normalizeCargoTomlForVersionCheck(tomlText) {
  const lines = normalizeLineEndings(tomlText).split('\n');
  let currentSection = '';

  const normalized = lines.map((line) => {
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      return line;
    }

    if (currentSection === 'package' || currentSection === 'workspace.package') {
      const doubleQuoted = line.match(/^(\s*version\s*=\s*)"[^"]*"(\s*(?:#.*)?)$/);
      if (doubleQuoted) {
        return `${doubleQuoted[1]}"__VERSION__"${doubleQuoted[2]}`;
      }
      const singleQuoted = line.match(/^(\s*version\s*=\s*)'[^']*'(\s*(?:#.*)?)$/);
      if (singleQuoted) {
        return `${singleQuoted[1]}'__VERSION__'${singleQuoted[2]}`;
      }
    }

    return line;
  });

  return normalized.join('\n');
}

export function isCargoTomlVersionOnlyChange(beforeText, afterText) {
  if (typeof beforeText !== 'string' || typeof afterText !== 'string') {
    return false;
  }
  return (
    normalizeCargoTomlForVersionCheck(beforeText) ===
    normalizeCargoTomlForVersionCheck(afterText)
  );
}

/**
 * Extract `[workspace].members` directory list from root `Cargo.toml`.
 */
export function parseWorkspaceMembers(rootCargoTomlText) {
  const lines = normalizeLineEndings(rootCargoTomlText).split('\n');
  let inWorkspace = false;
  let collectingMembers = false;
  let membersBuffer = '';

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '');
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (sectionMatch) {
      if (collectingMembers) {
        break;
      }
      inWorkspace = sectionMatch[1].trim() === 'workspace';
      continue;
    }
    if (!inWorkspace) {
      continue;
    }
    if (!collectingMembers) {
      const startMatch = line.match(/^\s*members\s*=\s*(\[.*)$/);
      if (startMatch) {
        collectingMembers = true;
        membersBuffer += startMatch[1];
        if (membersBuffer.includes(']')) {
          break;
        }
      }
    } else {
      membersBuffer += `\n${line}`;
      if (line.includes(']')) {
        break;
      }
    }
  }

  if (!membersBuffer) {
    return [];
  }

  const endIdx = membersBuffer.indexOf(']');
  const arrayBody = endIdx >= 0 ? membersBuffer.slice(0, endIdx + 1) : membersBuffer;
  const members = [];
  const itemRegex = /["']([^"']+)["']/g;
  let match = itemRegex.exec(arrayBody);
  while (match) {
    members.push(match[1].trim());
    match = itemRegex.exec(arrayBody);
  }
  return members;
}

/**
 * Extract `[package].name` from a Cargo.toml file.
 */
export function parsePackageName(cargoTomlText) {
  const lines = normalizeLineEndings(cargoTomlText).split('\n');
  let currentSection = '';
  for (const rawLine of lines) {
    const sectionMatch = rawLine.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }
    if (currentSection === 'package') {
      const nameMatch = rawLine.match(/^\s*name\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/);
      if (nameMatch) {
        return nameMatch[1].trim();
      }
    }
  }
  return null;
}

/**
 * Discover all local workspace crate names from root `Cargo.toml` and member `Cargo.toml` files.
 */
export function discoverWorkspaceCrateNames(rootCargoTomlText, readMemberCargoToml) {
  const names = new Set();
  if (typeof rootCargoTomlText !== 'string') {
    return names;
  }

  const rootPkgName = parsePackageName(rootCargoTomlText);
  if (rootPkgName) {
    names.add(rootPkgName);
  }

  const members = parseWorkspaceMembers(rootCargoTomlText);
  for (const member of members) {
    const memberTomlPath = `${member.replace(/\/+$/, '')}/Cargo.toml`;
    const memberToml = readMemberCargoToml(memberTomlPath);
    if (typeof memberToml === 'string') {
      const pkgName = parsePackageName(memberToml);
      if (pkgName) {
        names.add(pkgName);
      }
    }
  }

  return names;
}

/**
 * Normalize a `Cargo.lock` file by masking ONLY `version = "..."` inside local workspace
 * `[[package]]` entries (those whose `name` is in `workspaceCrateNames` AND that have no
 * `source = ...` entry). Third-party crates, dependency lists, checksums, and lockfile metadata
 * are preserved verbatim so any real dependency change causes a mismatch.
 */
export function normalizeCargoLockForWorkspaceVersionCheck(lockText, workspaceCrateNames) {
  const workspaceSet =
    workspaceCrateNames instanceof Set ? workspaceCrateNames : new Set(workspaceCrateNames ?? []);
  const lines = normalizeLineEndings(lockText).split('\n');
  const output = [];

  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() !== '[[package]]') {
      output.push(lines[i]);
      i += 1;
      continue;
    }

    const block = [lines[i]];
    i += 1;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('[[') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        break;
      }
      block.push(lines[i]);
      i += 1;
    }

    let pkgName = null;
    let hasSource = false;
    for (let j = 1; j < block.length; j += 1) {
      const nameMatch = block[j].match(/^name\s*=\s*"([^"]+)"\s*$/);
      if (nameMatch) {
        pkgName = nameMatch[1];
      } else if (/^source\s*=/.test(block[j])) {
        hasSource = true;
      }
    }

    if (pkgName && workspaceSet.has(pkgName) && !hasSource) {
      for (const blockLine of block) {
        const versionMatch = blockLine.match(/^(\s*version\s*=\s*)"[^"]*"(\s*)$/);
        if (versionMatch) {
          output.push(`${versionMatch[1]}"__WORKSPACE_VERSION__"${versionMatch[2]}`);
        } else {
          output.push(blockLine);
        }
      }
    } else {
      output.push(...block);
    }
  }

  return output.join('\n');
}

export function isCargoLockWorkspaceVersionOnlyChange(beforeLock, afterLock, workspaceCrateNames) {
  const workspaceSet =
    workspaceCrateNames instanceof Set ? workspaceCrateNames : new Set(workspaceCrateNames ?? []);
  if (workspaceSet.size === 0 || typeof beforeLock !== 'string' || typeof afterLock !== 'string') {
    return false;
  }
  return (
    normalizeCargoLockForWorkspaceVersionCheck(beforeLock, workspaceSet) ===
    normalizeCargoLockForWorkspaceVersionCheck(afterLock, workspaceSet)
  );
}

/**
 * Pure decision function for whether `release-cache-warm.yml` should run the 3-OS release build.
 * Fail-safe: returns `{ shouldWarm: true }` whenever inputs are incomplete or non-version changes
 * are detected.
 */
export function evaluateReleaseCacheWarmDecision({
  eventName,
  commitTitles,
  changedFiles,
  cargoTomlDiffs = {},
  cargoLockBefore = null,
  cargoLockAfter = null,
  workspaceCrateNames = [],
}) {
  if (eventName === 'workflow_dispatch') {
    return {
      shouldWarm: true,
      reason: 'Manual workflow_dispatch always warms release cache.',
    };
  }

  if (eventName !== 'push') {
    return {
      shouldWarm: true,
      reason: `Event "${eventName || 'unknown'}" defaults to warming release cache.`,
    };
  }

  if (!Array.isArray(commitTitles) || commitTitles.length === 0) {
    return {
      shouldWarm: true,
      reason: 'No commit titles found in push range; defaulting to warm.',
    };
  }

  const nonReleaseCommit = commitTitles.find((title) => !RELEASE_COMMIT_TITLE_REGEX.test(title));
  if (nonReleaseCommit !== undefined) {
    return {
      shouldWarm: true,
      reason: `Commit "${nonReleaseCommit}" does not match ^chore(release):; warming release cache.`,
    };
  }

  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return {
      shouldWarm: true,
      reason: 'No changed files found in push range; defaulting to warm.',
    };
  }

  for (const file of changedFiles) {
    if (ALWAYS_WARM_FILES.has(file)) {
      return {
        shouldWarm: true,
        reason: `Trigger file "${file}" changed; warming release cache.`,
      };
    }
  }

  const changedCargoTomls = changedFiles.filter((file) => /(^|\/)Cargo\.toml$/.test(file));
  for (const file of changedCargoTomls) {
    const diffEntry = cargoTomlDiffs[file];
    if (
      !diffEntry ||
      !isCargoTomlVersionOnlyChange(diffEntry.before, diffEntry.after)
    ) {
      return {
        shouldWarm: true,
        reason: `${file} contains non-version changes; warming release cache.`,
      };
    }
  }

  if (changedFiles.includes('Cargo.lock')) {
    if (
      !isCargoLockWorkspaceVersionOnlyChange(
        cargoLockBefore,
        cargoLockAfter,
        workspaceCrateNames,
      )
    ) {
      return {
        shouldWarm: true,
        reason: 'Cargo.lock contains non-workspace or third-party dependency changes; warming release cache.',
      };
    }
  }

  return {
    shouldWarm: false,
    reason:
      'Pure chore(release) workspace version bump with no third-party dependency changes; skipping release cache warm.',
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

function gitShowFile(sha, filePath, cwd, gitRunner) {
  try {
    return gitRunner(['show', `${sha}:${filePath}`], cwd);
  } catch {
    return null;
  }
}

/**
 * Inspect git history for a push range (`beforeSha..afterSha`) and decide whether to warm
 * the release compilation cache. Safely degrades to `shouldWarm: true` on shallow clones,
 * initial pushes, force-pushes, or missing commits.
 */
export function evaluateReleaseCacheWarmFromGit({
  eventName,
  beforeSha = '',
  afterSha = 'HEAD',
  cwd = process.cwd(),
  gitRunner = defaultRunGit,
}) {
  if (eventName === 'workflow_dispatch') {
    return {
      shouldWarm: true,
      reason: 'Manual workflow_dispatch always warms release cache.',
    };
  }

  if (eventName !== 'push') {
    return {
      shouldWarm: true,
      reason: `Event "${eventName || 'unknown'}" defaults to warming release cache.`,
    };
  }

  const trimmedBefore = String(beforeSha ?? '').trim();
  const trimmedAfter = String(afterSha ?? '').trim() || 'HEAD';

  if (!trimmedBefore || trimmedBefore === ZERO_SHA) {
    return {
      shouldWarm: true,
      reason: 'Base SHA is missing or zero (initial branch push); defaulting to warm.',
    };
  }

  if (trimmedBefore === trimmedAfter) {
    return {
      shouldWarm: true,
      reason: 'Before and after SHAs are identical; defaulting to warm.',
    };
  }

  if (!gitCommitExists(trimmedBefore, cwd, gitRunner) || !gitCommitExists(trimmedAfter, cwd, gitRunner)) {
    return {
      shouldWarm: true,
      reason: 'Base or head commit is unavailable in local git history (shallow clone); defaulting to warm.',
    };
  }

  if (!gitIsAncestor(trimmedBefore, trimmedAfter, cwd, gitRunner)) {
    return {
      shouldWarm: true,
      reason: 'Non-fast-forward push detected; defaulting to warm.',
    };
  }

  const commitTitles = gitRunner(['log', '--format=%s', `${trimmedBefore}..${trimmedAfter}`], cwd)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const changedFiles = gitRunner(['diff', '--name-only', trimmedBefore, trimmedAfter], cwd)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const cargoTomlDiffs = {};
  for (const file of changedFiles) {
    if (/(^|\/)Cargo\.toml$/.test(file)) {
      cargoTomlDiffs[file] = {
        before: gitShowFile(trimmedBefore, file, cwd, gitRunner),
        after: gitShowFile(trimmedAfter, file, cwd, gitRunner),
      };
    }
  }

  let cargoLockBefore = null;
  let cargoLockAfter = null;
  let workspaceCrateNames = new Set();

  if (changedFiles.includes('Cargo.lock')) {
    cargoLockBefore = gitShowFile(trimmedBefore, 'Cargo.lock', cwd, gitRunner);
    cargoLockAfter = gitShowFile(trimmedAfter, 'Cargo.lock', cwd, gitRunner);
    const rootCargoToml = gitShowFile(trimmedAfter, 'Cargo.toml', cwd, gitRunner);
    workspaceCrateNames = discoverWorkspaceCrateNames(rootCargoToml, (memberTomlPath) =>
      gitShowFile(trimmedAfter, memberTomlPath, cwd, gitRunner),
    );
  }

  return evaluateReleaseCacheWarmDecision({
    eventName,
    commitTitles,
    changedFiles,
    cargoTomlDiffs,
    cargoLockBefore,
    cargoLockAfter,
    workspaceCrateNames,
  });
}

function parseCliArgs(argv) {
  const opts = {
    event: process.env.GITHUB_EVENT_NAME ?? 'push',
    before: process.env.BEFORE_SHA ?? '',
    after: process.env.AFTER_SHA ?? 'HEAD',
    githubOutput: process.env.GITHUB_OUTPUT ?? '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--event') opts.event = argv[++i] ?? '';
    else if (arg === '--before') opts.before = argv[++i] ?? '';
    else if (arg === '--after') opts.after = argv[++i] ?? 'HEAD';
    else if (arg === '--github-output') opts.githubOutput = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function runCheckReleaseCacheWarmCli(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  gitRunner = defaultRunGit,
) {
  const opts = parseCliArgs(argv);
  const result = evaluateReleaseCacheWarmFromGit({
    eventName: opts.event,
    beforeSha: opts.before,
    afterSha: opts.after,
    cwd,
    gitRunner,
  });

  if (opts.githubOutput) {
    fs.appendFileSync(
      opts.githubOutput,
      `should_warm=${result.shouldWarm ? 'true' : 'false'}\n`,
      'utf8',
    );
  }

  console.log(`should_warm=${result.shouldWarm} (${result.reason})`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runCheckReleaseCacheWarmCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
