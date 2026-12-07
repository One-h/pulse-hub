import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release.yml');
const WARM_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release-cache-warm.yml');

type YamlPrimitive = string | number | boolean | null;
type YamlValue = YamlPrimitive | YamlValue[] | YamlObject;
interface YamlObject {
  [key: string]: YamlValue;
}

interface IndexedLine {
  lineNo: number;
  indent: number;
  raw: string;
  trimmed: string;
}

function parseScalar(rawValue: string): YamlValue {
  const value = rawValue.trim();
  if (value === '' || value === 'null' || value === '~') {
    return null;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  if (/^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (inner === '') {
      return [];
    }
    return inner.split(',').map((item) => parseScalar(item));
  }
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function splitKeyValue(text: string): { key: string; rest: string } | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === ':') {
      const next = text[i + 1];
      if (next === undefined || next === ' ') {
        const key = text.slice(0, i).trim();
        const rest = text.slice(i + 1).trim();
        if (key.length > 0) {
          return { key, rest };
        }
      }
    }
  }
  return null;
}

/**
 * Minimal, strict YAML subset parser tailored for GitHub Actions workflow files.
 * Handles nested mappings, block/inline sequences, scalars, comments, and block scalars (| / >).
 */
function parseWorkflowYaml(source: string): YamlObject {
  const rawLines = source.replace(/\r\n/g, '\n').split('\n');
  const lines: IndexedLine[] = rawLines.map((raw, idx) => {
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    return { lineNo: idx + 1, indent, raw, trimmed };
  });

  const nextSignificant = (startIndex: number): number => {
    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trimmed !== '' && !line.trimmed.startsWith('#')) {
        return i;
      }
      i += 1;
    }
    return -1;
  };

  const readBlockScalar = (startIndex: number, parentIndent: number): { value: string; nextIndex: number } => {
    const contentLines: string[] = [];
    let blockIndent: number | null = null;
    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trimmed === '') {
        contentLines.push('');
        i += 1;
        continue;
      }
      if (line.indent <= parentIndent) {
        break;
      }
      if (blockIndent === null) {
        blockIndent = line.indent;
      }
      contentLines.push(line.raw.slice(Math.min(blockIndent, line.indent)));
      i += 1;
    }
    return { value: contentLines.join('\n').trimEnd(), nextIndex: i };
  };

  const parseNode = (startIndex: number, minIndent: number): { value: YamlValue; nextIndex: number } => {
    const firstIdx = nextSignificant(startIndex);
    if (firstIdx === -1 || lines[firstIdx].indent < minIndent) {
      return { value: null, nextIndex: firstIdx === -1 ? lines.length : firstIdx };
    }

    const baseIndent = lines[firstIdx].indent;
    if (lines[firstIdx].trimmed.startsWith('- ')) {
      const items: YamlValue[] = [];
      let i = firstIdx;
      while (i < lines.length) {
        const idx = nextSignificant(i);
        if (idx === -1 || lines[idx].indent < baseIndent) {
          i = idx === -1 ? lines.length : idx;
          break;
        }
        const line = lines[idx];
        if (line.indent !== baseIndent || !line.trimmed.startsWith('- ')) {
          i = idx;
          break;
        }
        const itemBody = line.trimmed.slice(2).trim();
        const kv = splitKeyValue(itemBody);
        if (!kv) {
          items.push(parseScalar(itemBody));
          i = idx + 1;
          continue;
        }
        const itemObj: YamlObject = {};
        const itemFieldIndent = baseIndent + 2;
        if (kv.rest === '|' || kv.rest === '|-' || kv.rest === '>' || kv.rest === '>-') {
          const scalar = readBlockScalar(idx + 1, itemFieldIndent);
          itemObj[kv.key] = scalar.value;
          i = scalar.nextIndex;
        } else if (kv.rest === '') {
          const child = parseNode(idx + 1, itemFieldIndent + 1);
          itemObj[kv.key] = child.value;
          i = child.nextIndex;
        } else {
          itemObj[kv.key] = parseScalar(kv.rest);
          i = idx + 1;
        }

        // Parse remaining keys belonging to this sequence-item mapping
        while (i < lines.length) {
          const nextIdx = nextSignificant(i);
          if (nextIdx === -1 || lines[nextIdx].indent < itemFieldIndent) {
            i = nextIdx === -1 ? lines.length : nextIdx;
            break;
          }
          const nextLine = lines[nextIdx];
          if (nextLine.indent !== itemFieldIndent || nextLine.trimmed.startsWith('- ')) {
            i = nextIdx;
            break;
          }
          const subKv = splitKeyValue(nextLine.trimmed);
          if (!subKv) {
            throw new Error(`Invalid YAML mapping entry at line ${nextLine.lineNo}: ${nextLine.raw}`);
          }
          if (subKv.rest === '|' || subKv.rest === '|-' || subKv.rest === '>' || subKv.rest === '>-') {
            const scalar = readBlockScalar(nextIdx + 1, itemFieldIndent);
            itemObj[subKv.key] = scalar.value;
            i = scalar.nextIndex;
          } else if (subKv.rest === '') {
            const child = parseNode(nextIdx + 1, itemFieldIndent + 1);
            itemObj[subKv.key] = child.value;
            i = child.nextIndex;
          } else {
            itemObj[subKv.key] = parseScalar(subKv.rest);
            i = nextIdx + 1;
          }
        }
        items.push(itemObj);
      }
      return { value: items, nextIndex: i };
    }

    const obj: YamlObject = {};
    let i = firstIdx;
    while (i < lines.length) {
      const idx = nextSignificant(i);
      if (idx === -1 || lines[idx].indent < baseIndent) {
        i = idx === -1 ? lines.length : idx;
        break;
      }
      const line = lines[idx];
      if (line.indent !== baseIndent) {
        throw new Error(`Unexpected YAML indentation at line ${line.lineNo}: ${line.raw}`);
      }
      const kv = splitKeyValue(line.trimmed);
      if (!kv) {
        throw new Error(`Expected key: value at line ${line.lineNo}: ${line.raw}`);
      }
      if (kv.rest === '|' || kv.rest === '|-' || kv.rest === '>' || kv.rest === '>-') {
        const scalar = readBlockScalar(idx + 1, baseIndent);
        obj[kv.key] = scalar.value;
        i = scalar.nextIndex;
      } else if (kv.rest === '') {
        const child = parseNode(idx + 1, baseIndent + 1);
        obj[kv.key] = child.value;
        i = child.nextIndex;
      } else {
        obj[kv.key] = parseScalar(kv.rest);
        i = idx + 1;
      }
    }
    return { value: obj, nextIndex: i };
  };

  const parsed = parseNode(0, 0).value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Workflow root must be a YAML mapping');
  }
  return parsed;
}

function asObject(value: YamlValue | undefined, label: string): YamlObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected object for ${label}`);
  }
  return value;
}

function asArray(value: YamlValue | undefined, label: string): YamlValue[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected array for ${label}`);
  }
  return value;
}

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  with?: YamlObject;
}

function getSteps(job: YamlObject, label: string): WorkflowStep[] {
  return asArray(job.steps, `${label}.steps`).map((step, idx) => {
    const obj = asObject(step, `${label}.steps[${idx}]`);
    return {
      name: typeof obj.name === 'string' ? obj.name : undefined,
      uses: typeof obj.uses === 'string' ? obj.uses : undefined,
      run: typeof obj.run === 'string' ? obj.run : undefined,
      with:
        obj.with && typeof obj.with === 'object' && !Array.isArray(obj.with)
          ? obj.with
          : undefined,
    };
  });
}

function findStepByUsesPrefix(steps: WorkflowStep[], prefix: string): WorkflowStep {
  const step = steps.find((candidate) => candidate.uses?.startsWith(prefix));
  if (!step) {
    throw new Error(`Missing step using ${prefix}`);
  }
  return step;
}

function getMatrixTargets(job: YamlObject, label: string): Array<{ os: string; target: string }> {
  const strategy = asObject(job.strategy, `${label}.strategy`);
  const matrix = asObject(strategy.matrix, `${label}.strategy.matrix`);
  const include = asArray(matrix.include, `${label}.strategy.matrix.include`);
  return include.map((entry, idx) => {
    const row = asObject(entry, `${label}.strategy.matrix.include[${idx}]`);
    if (typeof row.os !== 'string' || typeof row.target !== 'string') {
      throw new Error(`Matrix entry ${idx} in ${label} must define string os and target`);
    }
    return { os: row.os, target: row.target };
  });
}

describe('L1: Release Cache Warm & Release Workflow Consistency (Issue #165)', () => {
  const releaseWorkflow = parseWorkflowYaml(fs.readFileSync(RELEASE_WORKFLOW_PATH, 'utf8'));
  const warmWorkflow = parseWorkflowYaml(fs.readFileSync(WARM_WORKFLOW_PATH, 'utf8'));

  const releaseJobs = asObject(releaseWorkflow.jobs, 'release.jobs');
  const releaseBuildJob = asObject(releaseJobs.build, 'release.jobs.build');
  const releaseBuildSteps = getSteps(releaseBuildJob, 'release.jobs.build');

  const warmJobs = asObject(warmWorkflow.jobs, 'warm.jobs');
  const warmJobEntries = Object.entries(warmJobs);
  const warmJob = asObject(warmJobEntries[0]?.[1], 'warm.jobs[0]');
  const warmSteps = getSteps(warmJob, 'warm.jobs[0]');

  it('enforces minimal permissions, cancel-in-progress concurrency, and scoped main/manual triggers on release-cache-warm.yml', () => {
    expect(warmJobEntries).toHaveLength(1);
    expect(warmWorkflow.permissions).toEqual({ contents: 'read' });
    expect(warmWorkflow.concurrency).toEqual({
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': true,
    });

    const onConfig = asObject(warmWorkflow.on, 'warm.on');
    expect(Object.prototype.hasOwnProperty.call(onConfig, 'workflow_dispatch')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(onConfig, 'pull_request')).toBe(false);

    const pushConfig = asObject(onConfig.push, 'warm.on.push');
    expect(pushConfig.branches).toEqual(['main']);
    expect(pushConfig.paths).toEqual([
      'Cargo.lock',
      'Cargo.toml',
      'crates/*/Cargo.toml',
      'src-tauri/Cargo.toml',
      '.github/workflows/release-cache-warm.yml',
    ]);
  });

  it('keeps target matrix, runner OS, env, Node/pnpm, Rust toolchain, and rust-cache shared-key 100% aligned between warm and release workflows', () => {
    expect(warmWorkflow.env).toEqual(releaseWorkflow.env);
    expect(warmJob['runs-on']).toBe(releaseBuildJob['runs-on']);

    const expectedMatrix = [
      { os: 'macos-latest', target: 'aarch64-apple-darwin' },
      { os: 'macos-latest', target: 'x86_64-apple-darwin' },
      { os: 'windows-latest', target: 'x86_64-pc-windows-msvc' },
    ];
    expect(getMatrixTargets(releaseBuildJob, 'release.build')).toEqual(expectedMatrix);
    expect(getMatrixTargets(warmJob, 'warm.job')).toEqual(expectedMatrix);

    const releaseCheckout = findStepByUsesPrefix(releaseBuildSteps, 'actions/checkout@');
    const warmCheckout = findStepByUsesPrefix(warmSteps, 'actions/checkout@');
    expect(warmCheckout.uses).toBe(releaseCheckout.uses);

    const releasePnpm = findStepByUsesPrefix(releaseBuildSteps, 'pnpm/action-setup@');
    const warmPnpm = findStepByUsesPrefix(warmSteps, 'pnpm/action-setup@');
    expect(warmPnpm.uses).toBe(releasePnpm.uses);
    expect(warmPnpm.with).toEqual(releasePnpm.with);

    const releaseNode = findStepByUsesPrefix(releaseBuildSteps, 'actions/setup-node@');
    const warmNode = findStepByUsesPrefix(warmSteps, 'actions/setup-node@');
    expect(warmNode.uses).toBe(releaseNode.uses);
    expect(warmNode.with).toEqual(releaseNode.with);
    expect(warmNode.with?.cache).toBe('pnpm');

    const releaseToolchain = findStepByUsesPrefix(releaseBuildSteps, 'dtolnay/rust-toolchain@');
    const warmToolchain = findStepByUsesPrefix(warmSteps, 'dtolnay/rust-toolchain@');
    expect(warmToolchain.uses).toBe(releaseToolchain.uses);
    expect(warmToolchain.with).toEqual(releaseToolchain.with);
    expect(warmToolchain.with?.targets).toBe('${{ matrix.target }}');

    const releaseRustCache = findStepByUsesPrefix(releaseBuildSteps, 'swatinem/rust-cache@');
    const warmRustCache = findStepByUsesPrefix(warmSteps, 'swatinem/rust-cache@');
    expect(warmRustCache.uses).toBe(releaseRustCache.uses);
    expect(warmRustCache.with?.['shared-key']).toBe('release-${{ matrix.target }}');
    expect(releaseRustCache.with?.['shared-key']).toBe(warmRustCache.with?.['shared-key']);
    expect(warmRustCache.with?.workspaces).toEqual(releaseRustCache.with?.workspaces);

    // Ensure action ordering preserves pnpm store discovery and rustc fingerprint hashing
    expect(warmSteps.indexOf(warmPnpm)).toBeLessThan(warmSteps.indexOf(warmNode));
    expect(warmSteps.indexOf(warmToolchain)).toBeLessThan(warmSteps.indexOf(warmRustCache));
    expect(releaseBuildSteps.indexOf(releasePnpm)).toBeLessThan(releaseBuildSteps.indexOf(releaseNode));
    expect(releaseBuildSteps.indexOf(releaseToolchain)).toBeLessThan(
      releaseBuildSteps.indexOf(releaseRustCache),
    );
  });

  it('warms frontend dist and Cargo release dependencies without packaging installers or publishing artifacts', () => {
    const combinedRunScripts = warmSteps
      .map((step) => step.run ?? '')
      .filter((script) => script.length > 0)
      .join('\n');

    expect(combinedRunScripts).toContain('pnpm install --frozen-lockfile');
    expect(combinedRunScripts).toContain('pnpm build');
    expect(combinedRunScripts).toContain(
      'cargo build --manifest-path src-tauri/Cargo.toml --release --target ${{ matrix.target }}',
    );
    expect(combinedRunScripts).not.toContain('tauri build');

    const usedActions = warmSteps.map((step) => step.uses ?? '');
    expect(usedActions.some((action) => action.startsWith('actions/upload-artifact@'))).toBe(false);
    expect(usedActions.some((action) => action.startsWith('softprops/action-gh-release@'))).toBe(
      false,
    );
  });

  it('disables dead tag cache uploads in release.yml while preserving workflow_dispatch cache writes and release publishing', () => {
    const releaseRustCache = findStepByUsesPrefix(releaseBuildSteps, 'swatinem/rust-cache@');
    expect(releaseRustCache.with?.['save-if']).toBe(
      "${{ !startsWith(github.ref, 'refs/tags/') }}",
    );

    const publishJob = asObject(releaseJobs.release, 'release.jobs.release');
    expect(publishJob.needs).toEqual(['build']);
    const publishSteps = getSteps(publishJob, 'release.jobs.release');
    const ghReleaseStep = findStepByUsesPrefix(publishSteps, 'softprops/action-gh-release@');
    expect(ghReleaseStep.uses).toBe('softprops/action-gh-release@v3');

    const publishRunScripts = publishSteps.map((step) => step.run ?? '').join('\n');
    expect(publishRunScripts).toContain('scripts/generate-updater-latest.mjs');
    expect(publishRunScripts).toContain('SHA256SUMS.txt');
  });
});
