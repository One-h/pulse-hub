import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFallbackReleaseSummary,
  buildGitHubReleaseBody,
  buildReleaseUrl,
  DEFAULT_MAX_UPDATER_NOTES_LENGTH,
  findPreviousReleaseTag,
  formatChangelogMarkdown,
  generateReleaseNotes,
  parseCommitEntry,
  parseReleaseTagVersion,
  runGenerateReleaseNotesCli,
  truncateUpdaterNotes,
  type GitCommandRunner,
} from '../scripts/generate-release-notes.mjs';
import {
  resolvePlatformAssetNames,
  runGenerateLatestCli,
} from '../scripts/generate-updater-latest.mjs';
import { asObject, findStepByUsesPrefix, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release.yml');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pulse-hub-release-changelog-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface MockGitRepoState {
  isShallow?: boolean;
  tags: string[];
  existingTagRefs?: string[];
  ancestors?: Record<string, string[]>;
  commitsByRange?: Record<string, string[]>;
}

function createMockGitRunner(state: MockGitRepoState): GitCommandRunner {
  const existingTagSet = new Set(state.existingTagRefs ?? state.tags);

  return (args) => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return state.isShallow ? 'true\n' : 'false\n';
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const refArg = args[args.length - 1] ?? '';
      const tagName = refArg.replace(/^refs\/tags\//, '').replace(/\^\{commit\}$/, '');
      if (existingTagSet.has(tagName)) {
        return `commit-sha-for-${tagName}\n`;
      }
      throw new Error(`fatal: Needed a single revision: ${refArg}`);
    }
    if (args[0] === 'tag' && (args[1] === '--merged' || args[1] === '--list')) {
      return `${state.tags.join('\n')}\n`;
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const ancestor = args[2];
      const descendant = args[3];
      const allowed = state.ancestors?.[descendant] ?? [];
      if (allowed.includes(ancestor)) {
        return '';
      }
      throw new Error(`Not an ancestor: ${ancestor} -> ${descendant}`);
    }
    if (args[0] === 'log' && args[1] === '--no-merges') {
      const range = args[args.length - 1] ?? '';
      const commits = state.commitsByRange?.[range];
      if (!commits) {
        throw new Error(`Unknown range: ${range}`);
      }
      return `${commits.join('\n')}\n`;
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('L1: Updater Release Changelog Generator (Issue #222)', () => {
  it('discovers the previous formal semver release tag while excluding pr-evidence, prereleases, and current tag', () => {
    expect(parseReleaseTagVersion('v0.1.6')).toEqual({
      raw: 'v0.1.6',
      major: 0,
      minor: 1,
      patch: 6,
      prerelease: null,
      isFormal: true,
    });
    expect(parseReleaseTagVersion('pr-evidence')).toBeNull();
    expect(parseReleaseTagVersion('v0.1.6-preview.42')?.isFormal).toBe(false);

    const tags = [
      'pr-evidence',
      'v0.1.0',
      'v0.1.2',
      'v0.1.5',
      'v0.1.6-preview.12',
      'v0.1.6',
      'v0.1.9',
      'v0.1.10',
      'nightly',
    ];

    expect(findPreviousReleaseTag(tags, 'v0.1.6')).toBe('v0.1.5');
    expect(findPreviousReleaseTag(tags, 'v0.1.10')).toBe('v0.1.9');
    expect(
      findPreviousReleaseTag(['pr-evidence', 'v0.1.5', 'v0.1.6-preview.3'], 'v0.1.6-preview.4'),
    ).toBe('v0.1.5');
    expect(findPreviousReleaseTag(['pr-evidence', 'v0.1.6'], 'v0.1.6')).toBeNull();
    expect(findPreviousReleaseTag(['pr-evidence'], 'v0.1.0')).toBeNull();
    expect(findPreviousReleaseTag([], 'v0.1.0')).toBeNull();
  });

  it('categorizes normal range commits into feat/fix/perf/refactor/other without download table or Gatekeeper noise', () => {
    expect(parseCommitEntry('chore(release): bump version to v0.1.6 (#218)')).toBeNull();
    expect(parseCommitEntry('Merge pull request #217 from One-h/feat/auto-deliver')).toBeNull();
    expect(parseCommitEntry('[feat] ACP 新增支持 dsh 本地引擎 (#171)')?.category).toBe('feat');

    const formatted = formatChangelogMarkdown({
      tag: 'v0.1.6',
      prevTag: 'v0.1.5',
      repo: 'One-h/pulse-hub',
      commits: [
        'chore(release): bump version to v0.1.6 (#218)',
        'feat: support global and per-session auto-deliver canvas artifacts toggle (#212) (#217)',
        'feat(settings): 重构设置弹窗宽屏左右分栏布局与信息架构 (#209) (#213)',
        'fix(canvas-runtime): stabilize ACP timeline scroll-to-bottom on message send (#210) (#211)',
        'perf(ci): replace buggy paths-filter with deterministic change detector (#214) (#216)',
        'refactor(core-bus): split monolithic bus store into submodules (#205)',
        'docs: refresh updater troubleshooting guide (#215)',
        'Merge pull request #213 from One-h/feat/settings',
      ],
    });

    expect(formatted.isFallback).toBe(false);
    expect(formatted.entryCount).toBe(6);
    expect(formatted.markdown).toContain('### 新功能 (Features)');
    expect(formatted.markdown).toContain(
      '- support global and per-session auto-deliver canvas artifacts toggle (#212) (#217)',
    );
    expect(formatted.markdown).toContain(
      '- **settings**: 重构设置弹窗宽屏左右分栏布局与信息架构 (#209) (#213)',
    );
    expect(formatted.markdown).toContain('### 问题修复 (Fixes)');
    expect(formatted.markdown).toContain(
      '- **canvas-runtime**: stabilize ACP timeline scroll-to-bottom on message send (#210) (#211)',
    );
    expect(formatted.markdown).toContain('### 性能优化 (Performance)');
    expect(formatted.markdown).toContain(
      '- **ci**: replace buggy paths-filter with deterministic change detector (#214) (#216)',
    );
    expect(formatted.markdown).toContain('### 重构改进 (Refactoring)');
    expect(formatted.markdown).toContain(
      '- **core-bus**: split monolithic bus store into submodules (#205)',
    );
    expect(formatted.markdown).toContain('### 其他变更 (Other Changes)');
    expect(formatted.markdown).toContain('- refresh updater troubleshooting guide (#215)');
    expect(formatted.markdown).toContain(
      'https://github.com/One-h/pulse-hub/compare/v0.1.5...v0.1.6',
    );

    // Ensure release bump noise and manual download/Gatekeeper instructions are absent
    expect(formatted.markdown).not.toContain('bump version to v0.1.6');
    expect(formatted.markdown).not.toContain('## Downloads');
    expect(formatted.markdown).not.toContain('Gatekeeper');
    expect(formatted.markdown).not.toContain('SmartScreen');
    expect(formatted.markdown).not.toContain('SHA256SUMS.txt');

    // Full GitHub Release body keeps both categorized changelog AND downloads/checksums/unsigned notes
    const releaseBody = buildGitHubReleaseBody({
      changelogMarkdown: formatted.markdown,
      tag: 'v0.1.6',
      repo: 'One-h/pulse-hub',
    });
    expect(releaseBody).toContain("## What's Changed");
    expect(releaseBody).toContain('### 新功能 (Features)');
    expect(releaseBody).toContain('## Downloads');
    expect(releaseBody).toContain('SHA256SUMS.txt');
    expect(releaseBody).toContain('### Verify Checksums');
    expect(releaseBody).toContain('Gatekeeper');
    expect(releaseBody).toContain('SmartScreen');
  });

  it('gracefully falls back to Pulse Hub <tag> summary on no previous tag, shallow clone, empty commit range, or git errors', () => {
    // 1. No previous formal tag (only pr-evidence + current tag)
    const noPrevResult = generateReleaseNotes({
      tag: 'v0.1.0',
      repo: 'One-h/pulse-hub',
      gitRunner: createMockGitRunner({
        tags: ['pr-evidence', 'v0.1.0'],
      }),
    });
    expect(noPrevResult.isFallback).toBe(true);
    expect(noPrevResult.prevTag).toBeNull();
    expect(noPrevResult.fallbackReason).toBe('no-previous-tag');
    expect(noPrevResult.updaterNotes).toContain('Pulse Hub v0.1.0');
    expect(noPrevResult.updaterNotes).toContain(
      'https://github.com/One-h/pulse-hub/releases/tag/v0.1.0',
    );
    expect(noPrevResult.updaterNotes).not.toContain('## Downloads');

    // 2. Empty commit range (only chore(release) version bump between v0.1.5 and v0.1.6)
    const emptyRangeResult = generateReleaseNotes({
      tag: 'v0.1.6',
      repo: 'One-h/pulse-hub',
      gitRunner: createMockGitRunner({
        tags: ['v0.1.5', 'v0.1.6'],
        ancestors: {
          'refs/tags/v0.1.6': ['v0.1.5'],
        },
        commitsByRange: {
          'v0.1.5..refs/tags/v0.1.6': ['chore(release): bump version to v0.1.6 (#218)'],
        },
      }),
    });
    expect(emptyRangeResult.isFallback).toBe(true);
    expect(emptyRangeResult.prevTag).toBe('v0.1.5');
    expect(emptyRangeResult.fallbackReason).toBe('empty-commit-range');
    expect(emptyRangeResult.updaterNotes).toContain('Pulse Hub v0.1.6');

    // 3. Shallow clone (`depth=1`) where previous tag is missing or unreachable never throws
    const shallowMissingPrev = generateReleaseNotes({
      tag: 'v0.1.6',
      repo: 'One-h/pulse-hub',
      gitRunner: createMockGitRunner({
        isShallow: true,
        tags: ['v0.1.6'],
      }),
    });
    expect(shallowMissingPrev.isShallow).toBe(true);
    expect(shallowMissingPrev.isFallback).toBe(true);
    expect(shallowMissingPrev.fallbackReason).toBe('shallow-without-previous-tag');
    expect(shallowMissingPrev.updaterNotes).toContain('Pulse Hub v0.1.6');

    const shallowUnreachablePrev = generateReleaseNotes({
      tag: 'v0.1.6',
      repo: 'One-h/pulse-hub',
      gitRunner: createMockGitRunner({
        isShallow: true,
        tags: ['v0.1.5', 'v0.1.6'],
        ancestors: {
          'refs/tags/v0.1.6': [],
        },
      }),
    });
    expect(shallowUnreachablePrev.isShallow).toBe(true);
    expect(shallowUnreachablePrev.isFallback).toBe(true);
    expect(shallowUnreachablePrev.fallbackReason).toBe('shallow-unreachable-previous-tag');
    expect(shallowUnreachablePrev.updaterNotes).toContain('Pulse Hub v0.1.6');
    expect(shallowUnreachablePrev.updaterNotes).toContain(
      'https://github.com/One-h/pulse-hub/releases/tag/v0.1.6',
    );

    // 4. Failing git runner (e.g. non-git directory) also falls back safely without throwing
    const brokenGitResult = generateReleaseNotes({
      tag: 'v0.1.7',
      repo: 'One-h/pulse-hub',
      gitRunner: () => {
        throw new Error('fatal: not a git repository');
      },
    });
    expect(brokenGitResult.isFallback).toBe(true);
    expect(brokenGitResult.updaterNotes).toBe(
      buildFallbackReleaseSummary({ tag: 'v0.1.7', repo: 'One-h/pulse-hub' }),
    );
  });

  it('truncates overly long updater notes cleanly without orphan headings and appends the GitHub Release URL', () => {
    const manyCommits = Array.from(
      { length: 40 },
      (_, idx) =>
        `feat(canvas-runtime): deliver incremental release improvement item number ${idx + 1} with detailed user-facing description (#${300 + idx})`,
    );
    const formatted = formatChangelogMarkdown({
      tag: 'v0.2.0',
      prevTag: 'v0.1.6',
      commits: manyCommits,
      repo: 'One-h/pulse-hub',
    });

    expect(formatted.markdown.length).toBeGreaterThan(DEFAULT_MAX_UPDATER_NOTES_LENGTH);

    const maxLength = 600;
    const truncated = truncateUpdaterNotes(formatted.markdown, {
      maxLength,
      tag: 'v0.2.0',
      repo: 'One-h/pulse-hub',
    });

    const expectedReleaseUrl = buildReleaseUrl('One-h/pulse-hub', 'v0.2.0');
    expect(truncated.length).toBeLessThanOrEqual(maxLength);
    expect(truncated).toContain('…');
    expect(truncated).toContain(expectedReleaseUrl);
    expect(truncated).toContain('### 新功能 (Features)');
    expect(truncated).not.toMatch(/###[^\n]+\n+\s*…/);

    // Verify dangling headings right at the truncation boundary are stripped cleanly
    const multiSection = [
      '### 新功能 (Features)',
      '- First feature item with a reasonable description (#101)',
      '- Second feature item with a reasonable description (#102)',
      '',
      '### 问题修复 (Fixes)',
      '- Very long fix item that definitely pushes the changelog text well past the tight character limit for this boundary test (#103)',
    ].join('\n');
    const boundaryTruncated = truncateUpdaterNotes(multiSection, {
      maxLength: 245,
      tag: 'v0.2.0',
      repo: 'One-h/pulse-hub',
    });
    expect(boundaryTruncated.length).toBeLessThanOrEqual(245);
    expect(boundaryTruncated).toContain(expectedReleaseUrl);
    expect(boundaryTruncated).not.toContain('### 问题修复 (Fixes)');
  });

  it('runs end-to-end from git history through generate-release-notes CLI into generate-updater-latest latest.json', () => {
    const outDir = makeTempDir('pulse-hub-e2e-out-');
    const updaterNotesPath = path.join(outDir, 'release-updater-notes.md');
    const releaseBodyPath = path.join(outDir, 'release-notes.md');
    const assetsDir = path.join(outDir, 'release-assets');
    const latestJsonPath = path.join(assetsDir, 'latest.json');
    fs.mkdirSync(assetsDir, { recursive: true });

    const mockGit = createMockGitRunner({
      tags: ['pr-evidence', 'v0.1.5', 'v0.1.6'],
      ancestors: {
        'refs/tags/v0.1.6': ['v0.1.5'],
      },
      commitsByRange: {
        'v0.1.5..refs/tags/v0.1.6': [
          'chore(release): bump version to v0.1.6',
          'feat(updater): show real changelog in update modal (#222)',
          'fix(canvas): avoid overlapping pinned cards (#223)',
          'perf(core-bus): reduce sqlite write contention (#224)',
        ],
      },
    });

    const cliResult = runGenerateReleaseNotesCli(
      [
        '--tag',
        'v0.1.6',
        '--repo',
        'One-h/pulse-hub',
        '--updater-notes-out',
        updaterNotesPath,
        '--release-body-out',
        releaseBodyPath,
      ],
      outDir,
      mockGit,
    );

    expect(cliResult.prevTag).toBe('v0.1.5');
    expect(cliResult.isFallback).toBe(false);
    expect(cliResult.entryCount).toBe(3);

    const assets = resolvePlatformAssetNames('0.1.6');
    for (const [platform, files] of Object.entries(assets)) {
      fs.writeFileSync(path.join(assetsDir, files.archive), `bin-${platform}`);
      fs.writeFileSync(path.join(assetsDir, files.sig), `sig-${platform}`);
    }

    runGenerateLatestCli(
      [
        '--assets-dir',
        assetsDir,
        '--version',
        '0.1.6',
        '--tag',
        'v0.1.6',
        '--repo',
        'One-h/pulse-hub',
        '--notes-file',
        updaterNotesPath,
        '--pub-date',
        '2026-12-08T10:00:00Z',
        '--out',
        latestJsonPath,
      ],
      outDir,
    );

    const latestJson = JSON.parse(fs.readFileSync(latestJsonPath, 'utf8'));
    expect(latestJson.version).toBe('0.1.6');
    expect(latestJson.notes).toContain('### 新功能 (Features)');
    expect(latestJson.notes).toContain('**updater**: show real changelog in update modal (#222)');
    expect(latestJson.notes).toContain('### 问题修复 (Fixes)');
    expect(latestJson.notes).toContain('**canvas**: avoid overlapping pinned cards (#223)');
    expect(latestJson.notes).toContain('### 性能优化 (Performance)');
    expect(latestJson.notes).toContain('**core-bus**: reduce sqlite write contention (#224)');
    expect(latestJson.notes).not.toContain('bump version to v0.1.6');
    expect(latestJson.notes).not.toContain('## Downloads');
    expect(latestJson.notes).not.toContain('Gatekeeper');
    expect(latestJson.notes).not.toContain('SmartScreen');

    const releaseBody = fs.readFileSync(releaseBodyPath, 'utf8');
    expect(releaseBody).toContain("## What's Changed");
    expect(releaseBody).toContain('show real changelog in update modal (#222)');
    expect(releaseBody).toContain('## Downloads');
    expect(releaseBody).toContain('SHA256SUMS.txt');
    expect(releaseBody).toContain('### Verify Checksums');
  });

  it('configures .github/workflows/release.yml release job with full git history, tags, changelog generation, and --notes-file passthrough', () => {
    const workflow = parseWorkflowYaml(fs.readFileSync(RELEASE_WORKFLOW_PATH, 'utf8'));
    const jobs = asObject(workflow.jobs, 'release.jobs');
    const releaseJob = asObject(jobs.release, 'release.jobs.release');
    const releaseSteps = getSteps(releaseJob, 'release.jobs.release');

    const checkoutStep = findStepByUsesPrefix(releaseSteps, 'actions/checkout@');
    expect(checkoutStep.with?.['fetch-depth']).toBe(0);
    expect(checkoutStep.with?.['fetch-tags']).toBe(true);

    const metaStep = releaseSteps.find((step) => step.id === 'meta');
    expect(metaStep?.run).toContain('scripts/generate-release-notes.mjs');
    expect(metaStep?.run).toContain('--updater-notes-out release-updater-notes.md');
    expect(metaStep?.run).toContain('--release-body-out release-notes.md');
    expect(metaStep?.run).toContain('scripts/generate-updater-latest.mjs');
    expect(metaStep?.run).toContain('--notes-file release-updater-notes.md');
    expect(metaStep?.run).not.toContain('--notes-file release-notes.md');

    const ghReleaseStep = findStepByUsesPrefix(releaseSteps, 'softprops/action-gh-release@');
    expect(ghReleaseStep.with?.body_path).toBe('release-notes.md');
    expect(ghReleaseStep.with?.generate_release_notes).toBe(false);
  });
});
