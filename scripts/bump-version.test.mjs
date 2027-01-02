import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'bump-version.mjs');
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function withTempWorkspace(version, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-bump-cli-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'pulse-hub', version }, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'Cargo.toml'),
      `[workspace]\nresolver = "2"\nmembers = [\n  "crates/widget-pkg",\n  "src-tauri",\n]\n\n[workspace.package]\nversion = "${version}"\nedition = "2021"\n`,
      'utf8',
    );
    fs.mkdirSync(path.join(dir, 'crates/widget-pkg'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'crates/widget-pkg/Cargo.toml'),
      '[package]\nname = "widget-pkg"\nversion.workspace = true\nedition.workspace = true\n',
      'utf8',
    );
    fs.mkdirSync(path.join(dir, 'src-tauri'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src-tauri/Cargo.toml'),
      '[package]\nname = "pulse-hub"\nversion.workspace = true\nedition.workspace = true\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'src-tauri/tauri.conf.json'),
      JSON.stringify({ productName: 'Pulse Hub', version }, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'Cargo.lock'),
      `version = 4\n\n[[package]]\nname = "pulse-hub"\nversion = "${version}"\n\n[[package]]\nname = "widget-pkg"\nversion = "${version}"\n`,
      'utf8',
    );
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function snapshotFiles(dir) {
  return {
    packageJson: fs.readFileSync(path.join(dir, 'package.json'), 'utf8'),
    cargoToml: fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf8'),
    tauriConf: fs.readFileSync(path.join(dir, 'src-tauri/tauri.conf.json'), 'utf8'),
    cargoLock: fs.readFileSync(path.join(dir, 'Cargo.lock'), 'utf8'),
  };
}

test('current mode verifies consistency, outputs metadata, and leaves files untouched', () => {
  withTempWorkspace('0.1.28', (dir) => {
    const before = snapshotFiles(dir);
    const outFile = path.join(dir, 'github-output.txt');

    const res = runCli(['current', '--cwd', dir, '--github-output', outFile]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Current version OK: 0\.1\.28 \(v0\.1\.28\); no files modified\./);
    assert.deepEqual(snapshotFiles(dir), before);

    const output = fs.readFileSync(outFile, 'utf8');
    assert.match(output, /^previous_version=0\.1\.28$/m);
    assert.match(output, /^version=0\.1\.28$/m);
    assert.match(output, /^tag_name=v0\.1\.28$/m);
    assert.match(output, /^needs_bump=false$/m);

    const jsonRes = runCli(['current', '--cwd', dir, '--json']);
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.previousVersion, '0.1.28');
    assert.equal(parsed.version, '0.1.28');
    assert.equal(parsed.tagName, 'v0.1.28');
    assert.deepEqual(parsed.updatedFiles, []);
    assert.equal(parsed.needsBump, false);
    assert.equal(parsed.verified, true);
  });
});

test('current mode fails when workspace versions drift without modifying files', () => {
  withTempWorkspace('0.1.28', (dir) => {
    const tauriPath = path.join(dir, 'src-tauri/tauri.conf.json');
    fs.writeFileSync(
      tauriPath,
      fs.readFileSync(tauriPath, 'utf8').replace('"0.1.28"', '"0.1.27"'),
      'utf8',
    );
    const before = snapshotFiles(dir);

    const res = runCli(['current', '--cwd', dir]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Version consistency check failed/);
    assert.match(res.stderr, /src-tauri\/tauri\.conf\.json/);
    assert.deepEqual(snapshotFiles(dir), before);
  });
});

test('current mode works on the live repository even when the current tag already exists', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const res = runCli(['current', '--json']);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.version, pkg.version);
  assert.equal(parsed.tagName, `v${pkg.version}`);
  assert.equal(parsed.needsBump, false);
  assert.deepEqual(parsed.updatedFiles, []);
});

test('--allow-current treats matching explicit semver as tag-only while still rejecting downgrades', () => {
  withTempWorkspace('0.1.28', (dir) => {
    const before = snapshotFiles(dir);
    const outFile = path.join(dir, 'github-output.txt');

    for (const spec of ['0.1.28', 'v0.1.28']) {
      const okRes = runCli([spec, '--allow-current', '--dry-run', '--cwd', dir, '--github-output', outFile]);
      assert.equal(okRes.status, 0, okRes.stderr);
      assert.match(okRes.stdout, /Current version OK: 0\.1\.28 \(v0\.1\.28\); no files modified\./);
      assert.deepEqual(snapshotFiles(dir), before);
    }

    const outText = fs.readFileSync(outFile, 'utf8');
    assert.match(outText, /^needs_bump=false$/m);

    const strictRes = runCli(['0.1.28', '--cwd', dir]);
    assert.notEqual(strictRes.status, 0);
    assert.match(strictRes.stderr, /strictly greater/i);
    assert.deepEqual(snapshotFiles(dir), before);

    const downgradeRes = runCli(['0.1.27', '--allow-current', '--dry-run', '--cwd', dir]);
    assert.notEqual(downgradeRes.status, 0);
    assert.match(downgradeRes.stderr, /strictly greater/i);
    assert.deepEqual(snapshotFiles(dir), before);
  });
});

test('--dry-run plans a bump with needs_bump=true without modifying files', () => {
  withTempWorkspace('0.1.27', (dir) => {
    const before = snapshotFiles(dir);
    const outFile = path.join(dir, 'github-output.txt');

    const res = runCli(['patch', '--allow-current', '--dry-run', '--cwd', dir, '--github-output', outFile]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Dry run bump: 0\.1\.27 -> 0\.1\.28 \(v0\.1\.28\); no files modified\./);
    assert.deepEqual(snapshotFiles(dir), before);

    const output = fs.readFileSync(outFile, 'utf8');
    assert.match(output, /^previous_version=0\.1\.27$/m);
    assert.match(output, /^version=0\.1\.28$/m);
    assert.match(output, /^tag_name=v0\.1\.28$/m);
    assert.match(output, /^needs_bump=true$/m);
  });
});

test('--dry-run fails fast when workspace versions drift', () => {
  withTempWorkspace('0.1.27', (dir) => {
    const lockPath = path.join(dir, 'Cargo.lock');
    fs.writeFileSync(
      lockPath,
      fs.readFileSync(lockPath, 'utf8').replace('name = "widget-pkg"\nversion = "0.1.27"', 'name = "widget-pkg"\nversion = "0.1.26"'),
      'utf8',
    );
    const before = snapshotFiles(dir);

    const res = runCli(['patch', '--allow-current', '--dry-run', '--cwd', dir]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Version consistency check failed/);
    assert.deepEqual(snapshotFiles(dir), before);
  });
});

test('--check-tag accepts matching stable and prerelease tags and rejects mismatches or bad formats', () => {
  withTempWorkspace('0.1.28', (dir) => {
    const okRes = runCli(['--check-tag', 'v0.1.28', '--cwd', dir]);
    assert.equal(okRes.status, 0, okRes.stderr);
    assert.match(okRes.stdout, /Tag version consistency OK: v0\.1\.28/);

    const jsonRes = runCli(['--check-tag', 'v0.1.28', '--cwd', dir, '--json']);
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tagName, 'v0.1.28');
    assert.equal(parsed.version, '0.1.28');

    const mismatchRes = runCli(['--check-tag', 'v0.1.29', '--cwd', dir]);
    assert.notEqual(mismatchRes.status, 0);
    assert.match(mismatchRes.stderr, /Tag "v0\.1\.29" does not match repository version "0\.1\.28"/);

    for (const invalidTag of [
      '0.1.28',
      'V0.1.28',
      'refs/tags/v0.1.28',
      'v01.2.8',
      'v0.1.28+build.1',
      'vbad-tag',
      ' v0.1.28',
      'v0.1.28 ',
    ]) {
      const badRes = runCli(['--check-tag', invalidTag, '--cwd', dir]);
      assert.notEqual(badRes.status, 0, `expected failure for tag "${invalidTag}"`);
      assert.match(badRes.stderr, /Invalid release tag/);
    }

    const comboCheck = runCli(['--check', '--check-tag', 'v0.1.28', '--cwd', dir]);
    assert.notEqual(comboCheck.status, 0);
    assert.match(comboCheck.stderr, /Cannot combine --check with --check-tag/);

    const comboTarget = runCli(['--check-tag', 'v0.1.28', 'patch', '--cwd', dir]);
    assert.notEqual(comboTarget.status, 0);
    assert.match(comboTarget.stderr, /Cannot combine --check-tag with a target version/);
  });

  withTempWorkspace('0.2.0-rc.1', (dir) => {
    const okRes = runCli(['--check-tag', 'v0.2.0-rc.1', '--cwd', dir]);
    assert.equal(okRes.status, 0, okRes.stderr);

    const mismatchRes = runCli(['--check-tag', 'v0.2.0', '--cwd', dir]);
    assert.notEqual(mismatchRes.status, 0);
    assert.match(mismatchRes.stderr, /does not match repository version "0\.2\.0-rc\.1"/);
  });
});

test('--check-tag fails when the tag matches package.json but another manifest drifted', () => {
  withTempWorkspace('0.1.28', (dir) => {
    const cargoPath = path.join(dir, 'Cargo.toml');
    fs.writeFileSync(
      cargoPath,
      fs.readFileSync(cargoPath, 'utf8').replace('version = "0.1.28"', 'version = "0.1.27"'),
      'utf8',
    );
    const res = runCli(['--check-tag', 'v0.1.28', '--cwd', dir]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Version consistency check failed/);
    assert.match(res.stderr, /Cargo\.toml \[workspace\.package\]/);
  });
});

test('--check-tag succeeds on the live repository for the current version tag', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const res = runCli(['--check-tag', `v${pkg.version}`]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`Tag version consistency OK: v${pkg.version.replace(/\./g, '\\.')}`));
});
