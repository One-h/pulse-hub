import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_SRC_TOP_LEVEL_DIRS,
  ALLOWED_SRC_TOP_LEVEL_FILES,
  FEATURE_DOMAINS,
  evaluateSrcTopLevel,
  runCheckSrcBoundariesCli,
} from '../scripts/check-src-boundaries.mjs';
import { asObject, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = process.cwd();
const tmpDirs: string[] = [];

function createValidSrcSkeleton(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-src-boundaries-'));
  tmpDirs.push(dir);
  for (const topDir of ALLOWED_SRC_TOP_LEVEL_DIRS) {
    fs.mkdirSync(path.join(dir, 'src', topDir), { recursive: true });
  }
  for (const topFile of ALLOWED_SRC_TOP_LEVEL_FILES) {
    fs.writeFileSync(path.join(dir, 'src', topFile), 'export {};\n');
  }
  for (const feature of FEATURE_DOMAINS) {
    fs.mkdirSync(path.join(dir, 'src/features', feature), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/features', feature, 'index.ts'), 'export {};\n');
  }
  return dir;
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('L1: Frontend src/ Top-Level Whitelist & Boundary Gate (Issue #378)', () => {
  it('enforces the exact src/ top-level directory and file whitelist on the repository', () => {
    const result = evaluateSrcTopLevel(REPO_ROOT);
    expect(result).toEqual({
      ok: true,
      srcExists: true,
      unexpectedEntries: [],
      missingRequiredDirs: [],
      missingRequiredFiles: [],
      missingFeatureIndexes: [],
    });

    const topLevelNames = fs.readdirSync(path.join(REPO_ROOT, 'src')).sort();
    expect(topLevelNames).toEqual(
      [...ALLOWED_SRC_TOP_LEVEL_DIRS, ...ALLOWED_SRC_TOP_LEVEL_FILES].sort(),
    );
  });

  it('has removed all legacy directories, ESLint allowlist, and TODO(#378) markers', () => {
    for (const legacy of [
      'src/canvas-runtime',
      'src/components',
      'src/hooks',
      'src/state',
      'src/styles',
      'src/theme',
      'src/i18n',
      'src/demo',
      'src/widgets',
      'src/generated',
      'src/App.tsx',
      'src/styles.css',
    ]) {
      expect(fs.existsSync(path.join(REPO_ROOT, legacy)), `${legacy} must not exist`).toBe(false);
    }

    const eslintConfig = fs.readFileSync(path.join(REPO_ROOT, 'eslint.config.js'), 'utf8');
    expect(eslintConfig).not.toContain('LEGACY_ALLOWLIST');

    const srcFiles = collectSourceFiles(path.join(REPO_ROOT, 'src'));
    const todoMatches = srcFiles.filter((file) =>
      fs.readFileSync(file, 'utf8').includes('TODO(#378)'),
    );
    expect(todoMatches).toEqual([]);
  });

  it('fails with exit code 1 when any unexpected directory or file is added to src/', () => {
    const repo = createValidSrcSkeleton();
    fs.mkdirSync(path.join(repo, 'src/components'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src/App.tsx'), 'export {};\n');

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = runCheckSrcBoundariesCli([], repo);
    expect(code).toBe(1);

    const errText = errSpy.mock.calls.flat().join('\n');
    expect(errText).toContain('src/components/');
    expect(errText).toContain('src/App.tsx');
  });

  it('wires pnpm boundaries:check into package.json and CI web-check without legacy:check', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['boundaries:check']).toBe('node scripts/check-src-boundaries.mjs');
    expect(pkg.scripts?.['legacy:check']).toBeUndefined();

    const ci = parseWorkflowYaml(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs = asObject(ci.jobs, 'ci.jobs');
    const webCheckJob = asObject(jobs['web-check'], 'ci.jobs.web-check');
    const steps = getSteps(webCheckJob, 'ci.jobs.web-check');
    expect(steps.some((step) => step.run?.includes('pnpm boundaries:check'))).toBe(true);
    expect(steps.some((step) => step.run?.includes('pnpm legacy:check'))).toBe(false);
  });
});
