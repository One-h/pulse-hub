import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BASELINE_REL_PATH,
  LEGACY_FROZEN_DIRS,
  evaluateLegacyFreeze,
  runCheckLegacyFrozenCli,
  writeLegacyBaseline,
} from '../scripts/check-legacy-frozen.mjs';
import { getSteps, parseWorkflowYaml, asObject } from './workflowYamlParser';

const REPO_ROOT = process.cwd();
const tmpDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-legacy-freeze-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'src/components'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/hooks'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/features/canvas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/components/Sample.tsx'), 'export const Sample = () => null;\n');
  fs.writeFileSync(path.join(dir, 'src/hooks/useSample.ts'), 'export function useSample() {}\n');
  writeLegacyBaseline({ repoRoot: dir });
  return dir;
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

describe('L1: Legacy Directory Freeze Gate & Features Skeleton (Issue #372)', () => {
  it('passes legacy freeze check on the current repository with zero added legacy files', () => {
    const result = evaluateLegacyFreeze({
      repoRoot: REPO_ROOT,
      baselinePath: path.join(REPO_ROOT, DEFAULT_BASELINE_REL_PATH),
    });

    expect(result.ok).toBe(true);
    expect(result.added).toEqual([]);
    expect(result.baselineCount).toBeGreaterThan(200);
    expect(result.currentCount).toBe(result.baselineCount);
    expect(result.frozenDirs).toEqual([...LEGACY_FROZEN_DIRS]);

    expect(fs.existsSync(path.join(REPO_ROOT, 'src/theme'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/i18n'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/demo'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/App.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/styles.css'))).toBe(false);
  });

  it('has the complete app/, shared/, and 9 features/*/index.ts skeleton', () => {
    for (const rel of [
      'src/app/App.tsx',
      'src/app/styles.css',
      'src/app/hud.css',
      'src/shared/ui/ConfirmModal.tsx',
      'src/shared/hooks/useToast.ts',
      'src/shared/lib/developerMode.ts',
      'src/shared/i18n/index.ts',
      'src/shared/theme/tokens.ts',
    ]) {
      expect(fs.existsSync(path.join(REPO_ROOT, rel)), `${rel} must exist`).toBe(true);
    }

    for (const feature of [
      'canvas',
      'widgets',
      'agent',
      'artifacts',
      'notifications',
      'hitl',
      'search',
      'settings',
      'desktop',
    ]) {
      expect(
        fs.existsSync(path.join(REPO_ROOT, 'src/features', feature, 'index.ts')),
        `src/features/${feature}/index.ts must exist`,
      ).toBe(true);
    }
  });

  it('allows deletions/migrations out of legacy dirs and adding files under features/ or shared/', () => {
    const repo = createTempRepo();
    fs.unlinkSync(path.join(repo, 'src/hooks/useSample.ts'));
    fs.writeFileSync(path.join(repo, 'src/features/canvas/NewModule.ts'), 'export const x = 1;\n');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = runCheckLegacyFrozenCli([], repo);
    expect(code).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('1 migrated/removed since baseline'));
  });

  it('fails with exit code 1 when any new file is added in frozen legacy directories or deleted legacy roots', () => {
    const repo = createTempRepo();
    fs.writeFileSync(path.join(repo, 'src/components/ForbiddenNew.tsx'), 'export {};\n');
    fs.mkdirSync(path.join(repo, 'src/theme'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src/theme/zombie.ts'), 'export {};\n');
    fs.writeFileSync(path.join(repo, 'src/App.tsx'), 'export {};\n');

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = runCheckLegacyFrozenCli([], repo);
    expect(code).toBe(1);

    const errText = errSpy.mock.calls.flat().join('\n');
    expect(errText).toContain('src/components/ForbiddenNew.tsx');
    expect(errText).toContain('src/theme/zombie.ts');
    expect(errText).toContain('src/App.tsx');
  });

  it('wires pnpm legacy:check into package.json and CI web-check job', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['legacy:check']).toBe('node scripts/check-legacy-frozen.mjs');

    const ci = parseWorkflowYaml(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs = asObject(ci.jobs, 'ci.jobs');
    const webCheckJob = asObject(jobs['web-check'], 'ci.jobs.web-check');
    const steps = getSteps(webCheckJob, 'ci.jobs.web-check');
    expect(steps.some((step) => step.run?.includes('pnpm legacy:check'))).toBe(true);
  });
});
