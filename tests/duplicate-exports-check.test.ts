import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateDuplicateTypeExports,
  runCheckDuplicateExportsCli,
} from '../scripts/check-duplicate-exports.mjs';
import { asObject, getSteps, parseWorkflowYaml } from './workflowYamlParser';

const REPO_ROOT = process.cwd();
const tmpDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-dup-types-'));
  tmpDirs.push(dir);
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

describe('L1: Duplicate Exported Type Check Gate (Issue #399)', () => {
  it('passes on the repository src/ tree with zero duplicate exported types', () => {
    const result = evaluateDuplicateTypeExports(REPO_ROOT);
    expect(result.ok).toBe(true);
    expect(result.srcExists).toBe(true);
    expect(result.scannedFiles).toBeGreaterThan(0);
    expect(result.exportedCount).toBeGreaterThan(0);
    expect(result.duplicates).toEqual([]);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/platform/api/types.ts'))).toBe(false);
  });

  it('does not flag re-exports, local non-exported declarations, or .d.ts files', () => {
    const repo = createTempRepo({
      'src/contracts/a.ts': 'export interface SharedDto { id: string; }\nexport type Mode = "a" | "b";\n',
      'src/features/demo/index.ts': 'export type { SharedDto, Mode } from "../../contracts/a";\n',
      'src/features/demo/localA.ts': 'interface InternalShape { x: number; }\ntype LocalAlias = string;\nexport const x: InternalShape & { m: LocalAlias } = { x: 1, m: "ok" };\n',
      'src/features/demo/localB.ts': 'interface InternalShape { y: number; }\ntype LocalAlias = number;\nexport const y: InternalShape & { m: LocalAlias } = { y: 2, m: 3 };\n',
      'src/vite-env.d.ts': 'export interface SharedDto { id: string; }\n',
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = runCheckDuplicateExportsCli([], repo);
    expect(code).toBe(0);
    expect(logSpy.mock.calls.flat().join('\n')).toContain('passed');
  });

  it('fails with exit code 1 when export interface or export type names collide in src/', () => {
    const repo = createTempRepo({
      'src/contracts/widget.ts': 'export interface WidgetBundle {\n  id: string;\n}\n',
      'src/features/canvas/model.ts': 'export interface WidgetBundle {\n  id: string;\n}\nexport type CanvasMode = "pan";\n',
      'src/features/desktop/types.tsx': 'export type CanvasMode = "edge";\nexport const ok = true;\n',
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = runCheckDuplicateExportsCli([], repo);
    expect(code).toBe(1);

    const errText = errSpy.mock.calls.flat().join('\n');
    expect(errText).toContain('WidgetBundle');
    expect(errText).toContain('src/contracts/widget.ts:1 (interface)');
    expect(errText).toContain('src/features/canvas/model.ts:1 (interface)');
    expect(errText).toContain('CanvasMode');
    expect(errText).toContain('src/features/canvas/model.ts:4 (type)');
    expect(errText).toContain('src/features/desktop/types.tsx:1 (type)');
  });

  it('wires pnpm types:dup-check into package.json and CI web-check job', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['types:dup-check']).toBe('node scripts/check-duplicate-exports.mjs');

    const ci = parseWorkflowYaml(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs = asObject(ci.jobs, 'ci.jobs');
    const webCheckJob = asObject(jobs['web-check'], 'ci.jobs.web-check');
    const steps = getSteps(webCheckJob, 'ci.jobs.web-check');
    expect(steps.some((step) => step.run?.includes('pnpm types:dup-check'))).toBe(true);
  });
});
