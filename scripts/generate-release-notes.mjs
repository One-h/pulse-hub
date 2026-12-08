import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_GITHUB_REPO = 'One-h/pulse-hub';
export const DEFAULT_MAX_UPDATER_NOTES_LENGTH = 2000;

export const CHANGELOG_SECTIONS = Object.freeze([
  { key: 'feat', title: '### 新功能 (Features)' },
  { key: 'fix', title: '### 问题修复 (Fixes)' },
  { key: 'perf', title: '### 性能优化 (Performance)' },
  { key: 'refactor', title: '### 重构改进 (Refactoring)' },
  { key: 'other', title: '### 其他变更 (Other Changes)' },
]);

const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const MERGE_COMMIT_RE = /^Merge (?:pull request|branch|remote-tracking branch)\b/i;
const RELEASE_BUMP_COMMIT_RE = /^chore\(release\):/i;
const CONVENTIONAL_COMMIT_RE = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const BRACKETED_COMMIT_RE = /^\[([a-zA-Z]+)\]\s*(.+)$/;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+.+$/;

function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

function defaultGitRunner(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function comparePrereleaseIdentifiers(a, b) {
  const aParts = a.split('.');
  const bParts = b.split('.');
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const aPart = aParts[i];
    const bPart = bParts[i];
    if (aPart === undefined) return -1;
    if (bPart === undefined) return 1;
    const aNum = /^\d+$/.test(aPart);
    const bNum = /^\d+$/.test(bPart);
    if (aNum && bNum) {
      const diff = Number.parseInt(aPart, 10) - Number.parseInt(bPart, 10);
      if (diff !== 0) return diff;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (aPart !== bPart) {
      return aPart < bPart ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Parse a `vMAJOR.MINOR.PATCH[-prerelease]` tag into structured semver components.
 * Non-semver tags (such as `pr-evidence`) return `null`.
 */
export function parseReleaseTagVersion(tag) {
  const raw = String(tag ?? '').trim();
  const match = raw.match(SEMVER_TAG_RE);
  if (!match) {
    return null;
  }
  const prerelease = match[4] ?? null;
  return {
    raw,
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease,
    isFormal: prerelease === null,
  };
}

export function compareParsedSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.isFormal !== b.isFormal) return a.isFormal ? 1 : -1;
  if (a.prerelease && b.prerelease) {
    return comparePrereleaseIdentifiers(a.prerelease, b.prerelease);
  }
  return 0;
}

function compareCoreVersion(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Find the immediately preceding formal semver release tag (`vX.Y.Z`), excluding
 * non-release tags (e.g. `pr-evidence`), prerelease tags, and `currentTag` itself.
 */
export function findPreviousReleaseTag(tags, currentTag = '') {
  const cleanCurrent = String(currentTag ?? '').trim();
  const currentParsed = parseReleaseTagVersion(cleanCurrent);
  const seen = new Set();
  const candidates = [];

  for (const rawTag of tags ?? []) {
    const trimmed = String(rawTag ?? '').trim();
    if (!trimmed || trimmed === cleanCurrent || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    const parsed = parseReleaseTagVersion(trimmed);
    if (!parsed || !parsed.isFormal) {
      continue;
    }
    if (currentParsed) {
      if (currentParsed.isFormal) {
        if (compareParsedSemver(parsed, currentParsed) >= 0) {
          continue;
        }
      } else if (compareCoreVersion(parsed, currentParsed) > 0) {
        continue;
      }
    }
    candidates.push(parsed);
  }

  candidates.sort((a, b) => compareParsedSemver(b, a));
  return candidates[0]?.raw ?? null;
}

export function buildReleaseUrl(repo, tag) {
  const cleanRepo = String(repo || DEFAULT_GITHUB_REPO).trim();
  const cleanTag = String(tag ?? '').trim();
  if (!cleanTag) {
    return `https://github.com/${cleanRepo}/releases`;
  }
  return `https://github.com/${cleanRepo}/releases/tag/${encodeURIComponent(cleanTag)}`;
}

export function buildCompareUrl(repo, prevTag, currentTag) {
  const cleanRepo = String(repo || DEFAULT_GITHUB_REPO).trim();
  const cleanPrev = String(prevTag ?? '').trim();
  const cleanCurrent = String(currentTag ?? '').trim();
  if (!cleanPrev || !cleanCurrent) {
    return buildReleaseUrl(cleanRepo, cleanCurrent);
  }
  return `https://github.com/${cleanRepo}/compare/${encodeURIComponent(cleanPrev)}...${encodeURIComponent(cleanCurrent)}`;
}

function mapCommitTypeToCategory(rawType) {
  switch (rawType.toLowerCase()) {
    case 'feat':
    case 'feature':
      return 'feat';
    case 'fix':
    case 'bugfix':
      return 'fix';
    case 'perf':
      return 'perf';
    case 'refactor':
      return 'refactor';
    default:
      return 'other';
  }
}

/**
 * Parse a single commit subject into a categorized changelog entry.
 * Returns `null` for empty lines, merge commits, and release version-bump commits.
 */
export function parseCommitEntry(rawSubject) {
  const raw = String(rawSubject ?? '').trim();
  if (!raw || MERGE_COMMIT_RE.test(raw) || RELEASE_BUMP_COMMIT_RE.test(raw)) {
    return null;
  }

  const conventional = raw.match(CONVENTIONAL_COMMIT_RE);
  if (conventional) {
    const type = conventional[1].toLowerCase();
    const scope = conventional[2] ? conventional[2].trim() : '';
    const summary = conventional[4].trim();
    if (!summary) {
      return null;
    }
    const category = mapCommitTypeToCategory(type);
    const displayLine = scope ? `- **${scope}**: ${summary}` : `- ${summary}`;
    return { category, type, scope, summary, raw, displayLine };
  }

  const bracketed = raw.match(BRACKETED_COMMIT_RE);
  if (bracketed) {
    const type = bracketed[1].toLowerCase();
    const summary = bracketed[2].trim();
    if (!summary) {
      return null;
    }
    const category = mapCommitTypeToCategory(type);
    return {
      category,
      type,
      scope: '',
      summary,
      raw,
      displayLine: `- ${summary}`,
    };
  }

  return {
    category: 'other',
    type: 'other',
    scope: '',
    summary: raw,
    raw,
    displayLine: `- ${raw}`,
  };
}

export function buildFallbackReleaseSummary({ tag, repo = DEFAULT_GITHUB_REPO }) {
  const cleanTag = String(tag ?? '').trim();
  const title = cleanTag ? `Pulse Hub ${cleanTag}` : 'Pulse Hub';
  const releaseUrl = buildReleaseUrl(repo, cleanTag);
  return `${title}\n\n[查看完整更新日志](${releaseUrl})`;
}

/**
 * Group commit subjects into clean bilingual changelog Markdown suitable for both
 * the in-app updater modal and GitHub Release notes (with zero download-table noise).
 */
export function formatChangelogMarkdown({
  tag,
  prevTag = null,
  commits = [],
  repo = DEFAULT_GITHUB_REPO,
  includeCompareLink = true,
}) {
  const sections = {
    feat: [],
    fix: [],
    perf: [],
    refactor: [],
    other: [],
  };
  const seenLines = new Set();

  for (const subject of commits ?? []) {
    const entry = parseCommitEntry(subject);
    if (!entry || seenLines.has(entry.displayLine)) {
      continue;
    }
    seenLines.add(entry.displayLine);
    sections[entry.category].push(entry.displayLine);
  }

  const blocks = [];
  let entryCount = 0;
  for (const { key, title } of CHANGELOG_SECTIONS) {
    const items = sections[key];
    if (items.length === 0) {
      continue;
    }
    entryCount += items.length;
    blocks.push(`${title}\n${items.join('\n')}`);
  }

  if (entryCount === 0) {
    return {
      markdown: buildFallbackReleaseSummary({ tag, repo }),
      isFallback: true,
      entryCount: 0,
      sections,
    };
  }

  if (includeCompareLink && prevTag && tag) {
    blocks.push(`[完整更新日志](${buildCompareUrl(repo, prevTag, tag)})`);
  }

  return {
    markdown: blocks.join('\n\n'),
    isFallback: false,
    entryCount,
    sections,
  };
}

function stripTrailingOrphanHeadings(text) {
  const lines = text.split('\n');
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim();
    if (last === '' || MARKDOWN_HEADING_RE.test(last)) {
      lines.pop();
    } else {
      break;
    }
  }
  return lines.join('\n').trimEnd();
}

/**
 * Enforce a maximum character length for `latest.json` `notes`.
 * When truncated, prefers clean line boundaries without orphan headings and appends
 * a link to the full GitHub Release page.
 */
export function truncateUpdaterNotes(
  notes,
  {
    maxLength = DEFAULT_MAX_UPDATER_NOTES_LENGTH,
    tag = '',
    repo = DEFAULT_GITHUB_REPO,
  } = {},
) {
  const normalized = normalizeLineEndings(notes).trim();
  if (!Number.isFinite(maxLength) || maxLength <= 0 || normalized.length <= maxLength) {
    return normalized;
  }

  const releaseUrl = buildReleaseUrl(repo, tag);
  const fullSuffix = `\n\n…\n\n[查看完整更新日志](${releaseUrl})`;
  const compactSuffix = `\n… ${releaseUrl}`;
  const suffix =
    maxLength > fullSuffix.length
      ? fullSuffix
      : maxLength > compactSuffix.length
        ? compactSuffix
        : '';

  if (!suffix) {
    return releaseUrl.length <= maxLength ? releaseUrl : releaseUrl.slice(0, maxLength);
  }

  const budget = maxLength - suffix.length;
  const rawSlice = normalized.slice(0, budget);
  const lastNewline = rawSlice.lastIndexOf('\n');
  const lineAligned = lastNewline > 0 ? rawSlice.slice(0, lastNewline) : rawSlice.trimEnd();
  let prefix = stripTrailingOrphanHeadings(lineAligned);

  if (!prefix) {
    prefix = rawSlice.trimEnd();
  }

  return `${prefix}${suffix}`;
}

export function buildGitHubReleaseBody({
  changelogMarkdown,
  tag = '',
  repo = DEFAULT_GITHUB_REPO,
}) {
  const bodyChangelog =
    normalizeLineEndings(changelogMarkdown).trim() ||
    buildFallbackReleaseSummary({ tag, repo });

  return [
    "## What's Changed",
    '',
    bodyChangelog,
    '',
    '---',
    '',
    '## Downloads',
    '',
    '| Platform | Architecture | Installer |',
    '| :--- | :--- | :--- |',
    '| **macOS** | Apple Silicon (`arm64`) | `*_aarch64.dmg` |',
    '| **macOS** | Intel (`x86_64`) | `*_x64.dmg` |',
    '| **Windows** | x64 (`x86_64` NSIS) | `*_x64-setup.exe` |',
    '| **Windows** | x64 (`x86_64` WiX MSI) | `*_x64_en-US.msi` |',
    '| **Checksums** | All installers | `SHA256SUMS.txt` |',
    '',
    '### Verify Checksums',
    '```bash',
    '# macOS / Linux',
    'shasum -a 256 -c SHA256SUMS.txt',
    '```',
    '```powershell',
    '# Windows (PowerShell)',
    'Get-FileHash .\\Pulse-Hub_*_x64-setup.exe -Algorithm SHA256',
    '```',
    '',
    '### Installation Notes (Unsigned Builds)',
    'If this build is not signed with an Apple Developer ID or Windows Authenticode certificate:',
    '- **macOS (Gatekeeper)**: After dragging `Pulse Hub.app` into `/Applications`, if macOS warns that the app cannot be opened or is from an unidentified developer:',
    '  1. Open **System Settings → Privacy & Security** and click **Open Anyway**, **or**',
    '  2. Run: `xattr -cr "/Applications/Pulse Hub.app"`',
    '- **Windows (SmartScreen)**: Click **More info → Run anyway** on the Windows Defender SmartScreen prompt.',
    '',
  ].join('\n');
}

function runGitSafe(gitRunner, args, cwd) {
  try {
    const stdout = String(gitRunner(args, cwd) ?? '');
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: '' };
  }
}

/**
 * Inspect git history to generate both concise updater notes (for `latest.json`) and
 * the full GitHub Release page body. Never throws on shallow clones, missing tags, or
 * empty commit ranges—gracefully falls back to a concise `Pulse Hub <tag>` summary.
 */
export function generateReleaseNotes({
  cwd = process.cwd(),
  tag = '',
  prevTag = '',
  targetRef = '',
  repo = DEFAULT_GITHUB_REPO,
  maxLength = DEFAULT_MAX_UPDATER_NOTES_LENGTH,
  gitRunner = defaultGitRunner,
} = {}) {
  const cleanTag = String(tag ?? '').trim();
  const cleanRepo = String(repo || DEFAULT_GITHUB_REPO).trim();

  const shallowRes = runGitSafe(gitRunner, ['rev-parse', '--is-shallow-repository'], cwd);
  const isShallow = shallowRes.ok && shallowRes.stdout.trim() === 'true';

  let effectiveTargetRef = String(targetRef ?? '').trim();
  if (!effectiveTargetRef) {
    if (cleanTag) {
      const tagCheck = runGitSafe(
        gitRunner,
        ['rev-parse', '--verify', '--quiet', `refs/tags/${cleanTag}^{commit}`],
        cwd,
      );
      effectiveTargetRef = tagCheck.ok ? `refs/tags/${cleanTag}` : 'HEAD';
    } else {
      effectiveTargetRef = 'HEAD';
    }
  }

  let resolvedPrevTag = String(prevTag ?? '').trim() || null;
  if (!resolvedPrevTag) {
    let tagsRes = runGitSafe(gitRunner, ['tag', '--merged', effectiveTargetRef], cwd);
    if (!tagsRes.ok) {
      tagsRes = runGitSafe(gitRunner, ['tag', '--list'], cwd);
    }
    if (tagsRes.ok) {
      const tags = normalizeLineEndings(tagsRes.stdout)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      resolvedPrevTag = findPreviousReleaseTag(tags, cleanTag);
    }
  }

  const buildFallbackResult = (fallbackReason) => {
    const fallbackMarkdown = buildFallbackReleaseSummary({ tag: cleanTag, repo: cleanRepo });
    const updaterNotes = truncateUpdaterNotes(fallbackMarkdown, {
      maxLength,
      tag: cleanTag,
      repo: cleanRepo,
    });
    return {
      tag: cleanTag,
      prevTag: resolvedPrevTag,
      range: null,
      isShallow,
      isFallback: true,
      fallbackReason,
      entryCount: 0,
      changelogMarkdown: fallbackMarkdown,
      updaterNotes,
      releaseBody: buildGitHubReleaseBody({
        changelogMarkdown: fallbackMarkdown,
        tag: cleanTag,
        repo: cleanRepo,
      }),
    };
  };

  if (!resolvedPrevTag) {
    return buildFallbackResult(isShallow ? 'shallow-without-previous-tag' : 'no-previous-tag');
  }

  const ancestorRes = runGitSafe(
    gitRunner,
    ['merge-base', '--is-ancestor', resolvedPrevTag, effectiveTargetRef],
    cwd,
  );
  if (!ancestorRes.ok) {
    return buildFallbackResult(isShallow ? 'shallow-unreachable-previous-tag' : 'unreachable-previous-tag');
  }

  const range = `${resolvedPrevTag}..${effectiveTargetRef}`;
  const logRes = runGitSafe(gitRunner, ['log', '--no-merges', '--format=%s', range], cwd);
  if (!logRes.ok) {
    return buildFallbackResult('git-log-failed');
  }

  const commits = normalizeLineEndings(logRes.stdout)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const formatted = formatChangelogMarkdown({
    tag: cleanTag,
    prevTag: resolvedPrevTag,
    commits,
    repo: cleanRepo,
    includeCompareLink: true,
  });

  const updaterNotes = truncateUpdaterNotes(formatted.markdown, {
    maxLength,
    tag: cleanTag,
    repo: cleanRepo,
  });

  return {
    tag: cleanTag,
    prevTag: resolvedPrevTag,
    range,
    isShallow,
    isFallback: formatted.isFallback,
    fallbackReason: formatted.isFallback ? 'empty-commit-range' : null,
    entryCount: formatted.entryCount,
    changelogMarkdown: formatted.markdown,
    updaterNotes,
    releaseBody: buildGitHubReleaseBody({
      changelogMarkdown: formatted.markdown,
      tag: cleanTag,
      repo: cleanRepo,
    }),
  };
}

function parseCliArgs(argv) {
  const opts = {
    tag: '',
    prevTag: '',
    targetRef: '',
    repo: DEFAULT_GITHUB_REPO,
    maxLength: DEFAULT_MAX_UPDATER_NOTES_LENGTH,
    updaterNotesOut: '',
    releaseBodyOut: '',
    cwd: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag') opts.tag = argv[++i] ?? '';
    else if (arg === '--prev-tag') opts.prevTag = argv[++i] ?? '';
    else if (arg === '--target-ref') opts.targetRef = argv[++i] ?? '';
    else if (arg === '--repo') opts.repo = argv[++i] ?? opts.repo;
    else if (arg === '--max-length') {
      const parsed = Number.parseInt(argv[++i] ?? '', 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error('--max-length must be a positive integer.');
      }
      opts.maxLength = parsed;
    } else if (arg === '--updater-notes-out') opts.updaterNotesOut = argv[++i] ?? '';
    else if (arg === '--release-body-out') opts.releaseBodyOut = argv[++i] ?? '';
    else if (arg === '--cwd') opts.cwd = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function runGenerateReleaseNotesCli(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  gitRunner = defaultGitRunner,
) {
  const opts = parseCliArgs(argv);
  const effectiveCwd = opts.cwd ? path.resolve(cwd, opts.cwd) : cwd;

  let tag = opts.tag;
  if (!tag) {
    const pkgPath = path.resolve(effectiveCwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.version) {
        tag = `v${String(pkg.version).trim().replace(/^v/i, '')}`;
      }
    }
  }

  const result = generateReleaseNotes({
    cwd: effectiveCwd,
    tag,
    prevTag: opts.prevTag,
    targetRef: opts.targetRef,
    repo: opts.repo,
    maxLength: opts.maxLength,
    gitRunner,
  });

  let updaterNotesPath = null;
  if (opts.updaterNotesOut) {
    updaterNotesPath = path.resolve(cwd, opts.updaterNotesOut);
    fs.mkdirSync(path.dirname(updaterNotesPath), { recursive: true });
    fs.writeFileSync(updaterNotesPath, `${result.updaterNotes}\n`, 'utf8');
  }

  let releaseBodyPath = null;
  if (opts.releaseBodyOut) {
    releaseBodyPath = path.resolve(cwd, opts.releaseBodyOut);
    fs.mkdirSync(path.dirname(releaseBodyPath), { recursive: true });
    fs.writeFileSync(releaseBodyPath, result.releaseBody, 'utf8');
  }

  const rangeDesc = result.isFallback
    ? `fallback (${result.fallbackReason})`
    : `${result.range} (${result.entryCount} entries)`;
  console.log(
    `Generated release notes for ${result.tag || '(untagged)'}: ${rangeDesc}; updater notes ${result.updaterNotes.length} chars.`,
  );

  return {
    ...result,
    updaterNotesPath,
    releaseBodyPath,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runGenerateReleaseNotesCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
