import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateDocLinks,
  extractDocLinks,
  extractHeadingSlugs,
  githubHeadingSlug,
  runCheckDocLinksCli,
} from '../scripts/check-doc-links.mjs';
import { asObject, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempRepo(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-doc-links-'));
}

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

describe('L1: Documentation Relative Links & Anchors Gate (Issue #443)', () => {
  it('passes against the real repository docs, AGENTS.md anchors, and README references', () => {
    const res = evaluateDocLinks(REPO_ROOT);
    expect(res.violations).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.scannedFiles).toContain('README.md');
    expect(res.scannedFiles).toContain('AGENTS.md');
    expect(res.scannedFiles).toContain('CONTRIBUTING.md');
    expect(res.scannedFiles).toContain('docs/layering.md');
    expect(res.scannedFiles).toContain('docs/layering-history.md');
    expect(res.checkedLinkCount).toBeGreaterThan(30);
  });

  it('ignores links inside fenced code blocks and inline code spans while keeping line numbers exact', () => {
    const md = [
      '# Title',
      '',
      'Inline `[fake](./missing-inline.ts)` should be ignored.',
      '',
      '```md',
      '![example](./test-results/issue-1-demo.png)',
      '[code-block](./missing-in-fence.ts)',
      '```',
      '',
      'Real [link](./real.ts) on line 10.',
    ].join('\n');

    expect(extractDocLinks(md)).toEqual([
      { target: './real.ts', line: 10, kind: 'markdown' },
    ]);
  });

  it('computes GitHub-compatible heading slugs including duplicate suffixes and CJK headings', () => {
    expect(githubHeadingSlug('## 1. Crate 分层与职责'.replace(/^##\s+/, ''))).toBe('1-crate-分层与职责');
    expect(githubHeadingSlug('7.2 L0–L5 单向依赖与防循环')).toBe('72-l0l5-单向依赖与防循环');
    expect(githubHeadingSlug('4.3 积木块（`RichBlock`）与双端一致性边界')).toBe(
      '43-积木块richblock与双端一致性边界',
    );

    const slugs = extractHeadingSlugs('# Overview\n\n## Details\n\n## Details\n');
    expect(slugs.has('overview')).toBe(true);
    expect(slugs.has('details')).toBe(true);
    expect(slugs.has('details-1')).toBe(true);
  });

  it('fails with non-zero exit code when a relative file link or heading anchor does not exist', () => {
    const tmp = makeTempRepo();
    try {
      writeFile(tmp, 'src/ok.ts', 'export const ok = 1;\n');
      writeFile(tmp, 'docs/guide.md', '# Guide\n\n## Real Section\n');
      writeFile(
        tmp,
        'README.md',
        [
          '# Root',
          '',
          '- [Valid](./src/ok.ts)',
          '- [Broken File](./src/does-not-exist.ts)',
          '- [Broken Anchor](./docs/guide.md#missing-section)',
          '- [Valid Anchor](./docs/guide.md#real-section)',
          '- [External](https://example.com/never-checked)',
        ].join('\n'),
      );

      const res = evaluateDocLinks(tmp);
      expect(res.ok).toBe(false);
      expect(res.violations).toHaveLength(2);
      expect(res.violations[0]).toMatchObject({
        file: 'README.md',
        line: 4,
        target: './src/does-not-exist.ts',
        reason: 'missing-target',
      });
      expect(res.violations[1]).toMatchObject({
        file: 'README.md',
        line: 5,
        target: './docs/guide.md#missing-section',
        reason: 'missing-anchor',
      });

      const exitCode = runCheckDocLinksCli(['--root', tmp]);
      expect(exitCode).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('is wired into package.json scripts and an always-run CI docs-check job', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['docs:links-check']).toBe('node scripts/check-doc-links.mjs');

    const ci = parseWorkflowYaml(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs = asObject(ci.jobs, 'ci.jobs');
    const docsJob = asObject(jobs['docs-check'], 'ci.jobs.docs-check');
    expect(docsJob['runs-on']).toBe('ubuntu-latest');
    // Must not depend on `changes.outputs.web` or `changes.outputs.rust` so docs-only PRs still run it
    expect(docsJob.if).toBeUndefined();
    const steps = getSteps(docsJob, 'ci.jobs.docs-check');
    expect(steps.some((s) => s.run?.includes('scripts/check-doc-links.mjs'))).toBe(true);
  });
});
