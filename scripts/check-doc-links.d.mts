export declare const ROOT_DOC_FILES: readonly string[];
export declare const DOCS_DIR: string;

export interface ExtractedDocLink {
  target: string;
  line: number;
  kind: 'markdown' | 'markdown-ref' | 'html';
}

export interface DocLinkViolation {
  file: string;
  line: number;
  target: string;
  reason: string;
  message: string;
}

export interface DocLinksEvaluation {
  ok: boolean;
  scannedFiles: string[];
  checkedLinkCount: number;
  violations: DocLinkViolation[];
}

export declare function stripMarkdownCode(markdown: string): string;
export declare function githubHeadingSlug(rawHeading: string): string;
export declare function extractHeadingSlugs(markdownText: string): Set<string>;
export declare function extractDocLinks(markdownText: string): ExtractedDocLink[];
export declare function collectTargetDocFiles(
  repoRoot: string,
): Array<{ rel: string; abs: string }>;
export declare function evaluateDocLinks(
  repoRoot: string,
  options?: { files?: string[] },
): DocLinksEvaluation;
export declare function runCheckDocLinksCli(argv?: string[], defaultRoot?: string): number;
