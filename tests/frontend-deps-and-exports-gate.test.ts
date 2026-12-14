import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_FEATURES,
  FEATURE_LAYERS,
  evaluateFrontendDeps,
  runCheckFrontendDepsCli,
} from '../scripts/check-frontend-deps.mjs';
import {
  DEFAULT_MAX_FEATURE_EXPORTS,
  analyzeFeatureIndexExports,
  evaluateFeatureExports,
  runCheckFeatureExportsCli,
} from '../scripts/check-feature-exports.mjs';
import { asObject, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = process.cwd();
const tmpDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-deps-gate-'));
  tmpDirs.push(dir);
  for (const feat of ALLOWED_FEATURES) {
    const indexAbs = path.join(dir, 'src', 'features', feat, 'index.ts');
    fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
    fs.writeFileSync(indexAbs, 'export {};\n', 'utf8');
  }
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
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

describe('L1: Frontend L0-L5 Dependency, Cycle & Feature Export Budget Gates (Issue #408)', () => {
  it('passes on the real repository src/ with 0 violations, 0 cycles, and all 9 feature indexes <= 40', () => {
    const depsRes = evaluateFrontendDeps(REPO_ROOT);
    expect(depsRes.ok).toBe(true);
    expect(depsRes.srcExists).toBe(true);
    expect(depsRes.scannedFiles).toBeGreaterThan(200);
    expect(depsRes.violations).toEqual([]);
    expect(depsRes.featureCycles).toEqual([]);
    expect(depsRes.fileCycles).toEqual([]);

    const exportsRes = evaluateFeatureExports(REPO_ROOT);
    expect(exportsRes.ok).toBe(true);
    expect(exportsRes.featuresDirExists).toBe(true);
    expect(exportsRes.maxExports).toBe(40);
    expect(exportsRes.violations).toEqual([]);
    expect(exportsRes.features.map((f) => f.feature)).toEqual([...ALLOWED_FEATURES].sort());
    for (const entry of exportsRes.features) {
      expect(entry.exists).toBe(true);
      expect(entry.wildcardExports).toEqual([]);
      expect(entry.exportCount).toBeLessThanOrEqual(40);
    }
  });

  it('rejects upward and same-layer feature dependencies (L0-L5)', () => {
    const upwardRepo = createTempRepo({
      'src/features/agent/index.ts': 'export const agentValue = 1;\n',
      'src/features/widgets/index.ts': "import { agentValue } from '@features/agent';\nexport { agentValue };\n",
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(runCheckFrontendDepsCli([], upwardRepo)).toBe(1);
    const upwardErr = errSpy.mock.calls.flat().join('\n');
    expect(upwardErr).toContain('feature-layer-violation');
    expect(upwardErr).toContain('widgets (L1) -> agent (L3)');

    errSpy.mockClear();

    const sameLayerRepo = createTempRepo({
      'src/features/hitl/index.ts': 'export const hitlFlag = true;\n',
      'src/features/notifications/index.ts': "import { hitlFlag } from '@features/hitl';\nexport { hitlFlag };\n",
    });
    expect(runCheckFrontendDepsCli([], sameLayerRepo)).toBe(1);
    const sameLayerErr = errSpy.mock.calls.flat().join('\n');
    expect(sameLayerErr).toContain('feature-layer-violation');
    expect(sameLayerErr).toContain('notifications (L4) -> hitl (L4)');
  });

  it('detects both file-level cycles and feature-level cycles via Tarjan SCC', () => {
    const fileCycleRepo = createTempRepo({
      'src/features/canvas/model/a.ts': "import { b } from './b';\nexport const a = () => b;\n",
      'src/features/canvas/model/b.ts': "import { c } from './c';\nexport const b = () => c;\n",
      'src/features/canvas/model/c.ts': "import type { a } from './a';\nexport type C = typeof a;\nexport const c = 1;\n",
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(runCheckFrontendDepsCli([], fileCycleRepo)).toBe(1);
    const fileCycleErr = errSpy.mock.calls.flat().join('\n');
    expect(fileCycleErr).toContain('file-cycle');
    expect(fileCycleErr).toContain('src/features/canvas/model/a.ts');
    expect(fileCycleErr).toContain('src/features/canvas/model/b.ts');
    expect(fileCycleErr).toContain('src/features/canvas/model/c.ts');

    errSpy.mockClear();

    const featureCycleRepo = createTempRepo({
      'src/features/canvas/index.ts': "import { w } from '@features/widgets';\nexport const c = w;\n",
      'src/features/widgets/index.ts': "import { c } from '@features/canvas';\nexport const w = c;\n",
    });
    expect(runCheckFrontendDepsCli([], featureCycleRepo)).toBe(1);
    const featCycleErr = errSpy.mock.calls.flat().join('\n');
    expect(featCycleErr).toContain('feature-cycle');
    expect(featCycleErr).toContain('canvas -> widgets -> canvas');
  });

  it('enforces shared/platform/preview/@tauri-apps/api and cross-feature barrel-only boundaries', () => {
    const repo = createTempRepo({
      'src/platform/preview/mock.ts': 'export const mock = true;\n',
      'src/shared/bad.ts': "import '@platform/preview/mock';\nimport '@features/canvas';\nexport const s = 1;\n",
      'src/platform/bad.ts': "import '@features/canvas';\nexport const p = 1;\n",
      'src/features/widgets/internal.ts': 'export const x = 1;\n',
      'src/features/agent/bad.ts': "import { x } from '@features/widgets/internal';\nimport '@tauri-apps/api/core';\nexport const y = isTauriRuntime() ? x : 0;\n",
      'src/app/bad.ts': "import { x } from '@features/widgets/internal';\nimport '@platform/preview/mock';\nexport const z = x;\n",
    });

    const res = evaluateFrontendDeps(repo);
    expect(res.ok).toBe(false);
    const rules = new Set(res.violations.map((v) => v.rule));
    expect(rules.has('shared-boundary')).toBe(true);
    expect(rules.has('platform-boundary')).toBe(true);
    expect(rules.has('feature-barrel-only')).toBe(true);
    expect(rules.has('tauri-api-isolation')).toBe(true);
    expect(rules.has('forbidden-tauri-runtime-branch')).toBe(true);
    expect(rules.has('forbidden-preview-import')).toBe(true);
  });

  it('counts all export forms accurately, forbids export *, and enforces <= 40 symbols', () => {
    const sample = `
      export const a = 1, b = 2;
      export function fn() {}
      export class Cls {}
      export interface Iface {}
      export type Alias = string;
      export { x, y as z, type T } from './other';
      export default function defFn() {}
    `;
    const parsed = analyzeFeatureIndexExports('src/features/demo/index.ts', sample);
    expect(parsed.wildcardExports).toEqual([]);
    expect(parsed.exportCount).toBe(10);

    const fortyOneLines = Array.from({ length: 41 }, (_, i) => `export const s${i} = ${i};`).join('\n');
    const overLimitRepo = createTempRepo({
      'src/features/widgets/index.ts': fortyOneLines,
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(runCheckFeatureExportsCli([], overLimitRepo)).toBe(1);
    expect(errSpy.mock.calls.flat().join('\n')).toContain('41 symbols');
    expect(DEFAULT_MAX_FEATURE_EXPORTS).toBe(40);

    errSpy.mockClear();

    const wildcardRepo = createTempRepo({
      'src/features/hitl/index.ts': "export * from './model/hitlHelpers';\n",
    });
    expect(runCheckFeatureExportsCli([], wildcardRepo)).toBe(1);
    expect(errSpy.mock.calls.flat().join('\n')).toContain('Wildcard re-export');
  });

  it('wires pnpm deps:check, pnpm exports:check, CI web-check, and ESLint L0-L5 rules', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['deps:check']).toBe('node scripts/check-frontend-deps.mjs');
    expect(pkg.scripts?.['exports:check']).toBe('node scripts/check-feature-exports.mjs');

    const ci = parseWorkflowYaml(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs = asObject(ci.jobs, 'ci.jobs');
    const webCheckJob = asObject(jobs['web-check'], 'ci.jobs.web-check');
    const steps = getSteps(webCheckJob, 'ci.jobs.web-check');
    expect(steps.some((step) => step.run?.includes('pnpm deps:check'))).toBe(true);
    expect(steps.some((step) => step.run?.includes('pnpm exports:check'))).toBe(true);

    const eslintText = fs.readFileSync(path.join(REPO_ROOT, 'eslint.config.js'), 'utf8');
    for (const feat of Object.keys(FEATURE_LAYERS)) {
      expect(eslintText).toContain(feat);
    }
    expect(eslintText).toContain('FEATURE_LAYERS');
  });
});
