import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLatestManifest,
  buildReleaseDownloadUrl,
  normalizeVersion,
  resolvePlatformAssetNames,
  runGenerateLatestCli,
} from '../scripts/generate-updater-latest.mjs';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-updater-latest-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('L1: Tauri v2 Updater latest.json Generator (Issue #153)', () => {
  it('normalizes versions and produces distinct architecture-scoped macOS and Windows asset names', () => {
    expect(normalizeVersion('v0.2.0')).toBe('0.2.0');
    expect(normalizeVersion(' 0.2.1 ')).toBe('0.2.1');

    const names = resolvePlatformAssetNames('v0.2.0');
    expect(names['darwin-aarch64']).toEqual({
      archive: 'Pulse-Hub_0.2.0_aarch64.app.tar.gz',
      sig: 'Pulse-Hub_0.2.0_aarch64.app.tar.gz.sig',
    });
    expect(names['darwin-x86_64']).toEqual({
      archive: 'Pulse-Hub_0.2.0_x64.app.tar.gz',
      sig: 'Pulse-Hub_0.2.0_x64.app.tar.gz.sig',
    });
    expect(names['windows-x86_64']).toEqual({
      archive: 'Pulse-Hub_0.2.0_x64-setup.exe',
      sig: 'Pulse-Hub_0.2.0_x64-setup.exe.sig',
    });
    expect(names['darwin-aarch64'].archive).not.toBe(names['darwin-x86_64'].archive);

    expect(
      buildReleaseDownloadUrl('One-h/pulse-hub', 'v0.2.0', 'Pulse-Hub_0.2.0_aarch64.app.tar.gz'),
    ).toBe(
      'https://github.com/One-h/pulse-hub/releases/download/v0.2.0/Pulse-Hub_0.2.0_aarch64.app.tar.gz',
    );
  });

  it('builds a valid Tauri v2 latest.json containing darwin-aarch64, darwin-x86_64, and windows-x86_64', () => {
    const dir = makeTempDir();
    const version = '0.2.0';
    const assets = resolvePlatformAssetNames(version);

    for (const [platform, files] of Object.entries(assets)) {
      fs.writeFileSync(path.join(dir, files.archive), `binary-${platform}`);
      fs.writeFileSync(path.join(dir, files.sig), `  sig-content-${platform}\n`);
    }

    const result = buildLatestManifest({
      assetsDir: dir,
      version,
      tag: 'v0.2.0',
      repo: 'One-h/pulse-hub',
      notes: '## Highlights\n- In-app updater',
      pubDate: '2026-12-07T08:00:00.000Z',
    });

    expect(result.missingPlatforms).toEqual([]);
    expect(result.foundPlatforms.sort()).toEqual([
      'darwin-aarch64',
      'darwin-x86_64',
      'windows-x86_64',
    ]);
    expect(result.manifest).toEqual({
      version: '0.2.0',
      notes: '## Highlights\n- In-app updater',
      pub_date: '2026-12-07T08:00:00.000Z',
      platforms: {
        'darwin-aarch64': {
          signature: 'sig-content-darwin-aarch64',
          url: 'https://github.com/One-h/pulse-hub/releases/download/v0.2.0/Pulse-Hub_0.2.0_aarch64.app.tar.gz',
        },
        'darwin-x86_64': {
          signature: 'sig-content-darwin-x86_64',
          url: 'https://github.com/One-h/pulse-hub/releases/download/v0.2.0/Pulse-Hub_0.2.0_x64.app.tar.gz',
        },
        'windows-x86_64': {
          signature: 'sig-content-windows-x86_64',
          url: 'https://github.com/One-h/pulse-hub/releases/download/v0.2.0/Pulse-Hub_0.2.0_x64-setup.exe',
        },
      },
    });
  });

  it('gracefully skips manifest generation when no .sig files exist (unsigned release builds)', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'Pulse-Hub_0.2.0_aarch64.dmg'), 'dmg-bytes');

    const result = buildLatestManifest({
      assetsDir: dir,
      version: '0.2.0',
      tag: 'v0.2.0',
    });

    expect(result.manifest).toBeNull();
    expect(result.foundPlatforms).toEqual([]);
    expect(result.missingPlatforms).toHaveLength(3);
  });

  it('fails fast when a .sig file exists without its matching archive or has empty content', () => {
    const dirMissingArchive = makeTempDir();
    fs.writeFileSync(
      path.join(dirMissingArchive, 'Pulse-Hub_0.2.0_aarch64.app.tar.gz.sig'),
      'valid-sig',
    );
    expect(() =>
      buildLatestManifest({
        assetsDir: dirMissingArchive,
        version: '0.2.0',
        tag: 'v0.2.0',
      }),
    ).toThrow(/missing/i);

    const dirEmptySig = makeTempDir();
    fs.writeFileSync(path.join(dirEmptySig, 'Pulse-Hub_0.2.0_x64-setup.exe'), 'exe-bytes');
    fs.writeFileSync(path.join(dirEmptySig, 'Pulse-Hub_0.2.0_x64-setup.exe.sig'), '   \n');
    expect(() =>
      buildLatestManifest({
        assetsDir: dirEmptySig,
        version: '0.2.0',
        tag: 'v0.2.0',
      }),
    ).toThrow(/empty/i);
  });

  it('runs end-to-end as a CLI script writing latest.json cleanly', () => {
    const dir = makeTempDir();
    const notesPath = path.join(dir, 'notes.md');
    const outPath = path.join(dir, 'latest.json');
    fs.writeFileSync(notesPath, 'Release body from CI');

    const assets = resolvePlatformAssetNames('0.3.0');
    for (const [platform, files] of Object.entries(assets)) {
      fs.writeFileSync(path.join(dir, files.archive), `bin-${platform}`);
      fs.writeFileSync(path.join(dir, files.sig), `sig-${platform}`);
    }

    runGenerateLatestCli([
      '--assets-dir',
      dir,
      '--version',
      '0.3.0',
      '--tag',
      'v0.3.0',
      '--repo',
      'One-h/pulse-hub',
      '--notes-file',
      notesPath,
      '--pub-date',
      '2026-12-07T09:00:00Z',
      '--out',
      outPath,
    ]);

    const written = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    expect(written.version).toBe('0.3.0');
    expect(written.notes).toBe('Release body from CI');
    expect(Object.keys(written.platforms).sort()).toEqual([
      'darwin-aarch64',
      'darwin-x86_64',
      'windows-x86_64',
    ]);
  });
});
