import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  asObject,
  findStepByUsesPrefix,
  getMatrixTargets,
  getSteps,
  parseWorkflowYaml,
} from './workflowYamlParser';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release.yml');
const WARM_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/release-cache-warm.yml');

describe('L1: Release Cache Warm & Release Workflow Consistency (Issue #165 & #177)', () => {
  const releaseWorkflow = parseWorkflowYaml(fs.readFileSync(RELEASE_WORKFLOW_PATH, 'utf8'));
  const warmWorkflow = parseWorkflowYaml(fs.readFileSync(WARM_WORKFLOW_PATH, 'utf8'));

  const releaseJobs = asObject(releaseWorkflow.jobs, 'release.jobs');
  const releaseBuildJob = asObject(releaseJobs.build, 'release.jobs.build');
  const releaseBuildSteps = getSteps(releaseBuildJob, 'release.jobs.build');

  const warmJobs = asObject(warmWorkflow.jobs, 'warm.jobs');
  const warmJobNames = Object.keys(warmJobs);
  const checkJob = asObject(warmJobs.check, 'warm.jobs.check');
  const checkSteps = getSteps(checkJob, 'warm.jobs.check');
  const warmJob = asObject(warmJobs.warm, 'warm.jobs.warm');
  const warmSteps = getSteps(warmJob, 'warm.jobs.warm');

  it('enforces minimal permissions, cancel-in-progress concurrency, scoped main/manual triggers, and lightweight check pre-gate on release-cache-warm.yml', () => {
    expect(warmJobNames).toEqual(['check', 'warm']);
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

    // Lightweight ubuntu-latest pre-check job gates the 3-OS warm matrix
    expect(checkJob['runs-on']).toBe('ubuntu-latest');
    const checkOutputs = asObject(checkJob.outputs, 'warm.jobs.check.outputs');
    expect(checkOutputs.should_warm).toBe('${{ steps.decide.outputs.should_warm }}');

    const checkCheckout = findStepByUsesPrefix(checkSteps, 'actions/checkout@');
    expect(checkCheckout.if).toBe("github.event_name != 'workflow_dispatch'");
    expect(checkCheckout.with?.['fetch-depth']).toBe(0);

    const decideStep = checkSteps.find((step) => step.id === 'decide');
    expect(decideStep?.run).toContain('scripts/check-release-cache-warm.mjs');
    expect(decideStep?.run).toContain('workflow_dispatch');

    expect(warmJob.needs).toEqual(['check']);
    expect(warmJob.if).toBe("needs.check.outputs.should_warm == 'true'");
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
    expect(publishJob.needs).toEqual(['verify-ci', 'prepare-release', 'build']);
    const publishSteps = getSteps(publishJob, 'release.jobs.release');
    const ghReleaseStep = findStepByUsesPrefix(publishSteps, 'softprops/action-gh-release@');
    expect(ghReleaseStep.uses).toBe('softprops/action-gh-release@v3');

    const publishRunScripts = publishSteps.map((step) => step.run ?? '').join('\n');
    expect(publishRunScripts).toContain('scripts/generate-updater-latest.mjs');
    expect(publishRunScripts).toContain('SHA256SUMS.txt');
  });
});
