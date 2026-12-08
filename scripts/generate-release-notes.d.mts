export declare const DEFAULT_GITHUB_REPO: string;
export declare const DEFAULT_MAX_UPDATER_NOTES_LENGTH: number;

export type ChangelogCategory = 'feat' | 'fix' | 'perf' | 'refactor' | 'other';

export interface ChangelogSectionMeta {
  readonly key: ChangelogCategory;
  readonly title: string;
}

export declare const CHANGELOG_SECTIONS: readonly ChangelogSectionMeta[];

export interface ParsedReleaseTagVersion {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  isFormal: boolean;
}

export interface ParsedCommitEntry {
  category: ChangelogCategory;
  type: string;
  scope: string;
  summary: string;
  raw: string;
  displayLine: string;
}

export interface FormatChangelogOptions {
  tag: string;
  prevTag?: string | null;
  commits?: readonly string[];
  repo?: string;
  includeCompareLink?: boolean;
}

export interface FormatChangelogResult {
  markdown: string;
  isFallback: boolean;
  entryCount: number;
  sections: Record<ChangelogCategory, string[]>;
}

export interface TruncateUpdaterNotesOptions {
  maxLength?: number;
  tag?: string;
  repo?: string;
}

export interface BuildFallbackReleaseSummaryOptions {
  tag: string;
  repo?: string;
}

export interface BuildGitHubReleaseBodyOptions {
  changelogMarkdown: string;
  tag?: string;
  repo?: string;
}

export type GitCommandRunner = (args: string[], cwd: string) => string;

export interface GenerateReleaseNotesOptions {
  cwd?: string;
  tag?: string;
  prevTag?: string;
  targetRef?: string;
  repo?: string;
  maxLength?: number;
  gitRunner?: GitCommandRunner;
}

export interface GenerateReleaseNotesResult {
  tag: string;
  prevTag: string | null;
  range: string | null;
  isShallow: boolean;
  isFallback: boolean;
  fallbackReason: string | null;
  entryCount: number;
  changelogMarkdown: string;
  updaterNotes: string;
  releaseBody: string;
}

export declare function parseReleaseTagVersion(tag: string): ParsedReleaseTagVersion | null;
export declare function compareParsedSemver(
  a: ParsedReleaseTagVersion,
  b: ParsedReleaseTagVersion,
): number;
export declare function findPreviousReleaseTag(
  tags: readonly string[],
  currentTag?: string,
): string | null;
export declare function buildReleaseUrl(repo: string, tag: string): string;
export declare function buildCompareUrl(
  repo: string,
  prevTag: string,
  currentTag: string,
): string;
export declare function parseCommitEntry(rawSubject: string): ParsedCommitEntry | null;
export declare function buildFallbackReleaseSummary(
  options: BuildFallbackReleaseSummaryOptions,
): string;
export declare function formatChangelogMarkdown(
  options: FormatChangelogOptions,
): FormatChangelogResult;
export declare function truncateUpdaterNotes(
  notes: string,
  options?: TruncateUpdaterNotesOptions,
): string;
export declare function buildGitHubReleaseBody(
  options: BuildGitHubReleaseBodyOptions,
): string;
export declare function generateReleaseNotes(
  options?: GenerateReleaseNotesOptions,
): GenerateReleaseNotesResult;
export declare function runGenerateReleaseNotesCli(
  argv?: string[],
  cwd?: string,
  gitRunner?: GitCommandRunner,
): GenerateReleaseNotesResult & {
  updaterNotesPath: string | null;
  releaseBodyPath: string | null;
};
