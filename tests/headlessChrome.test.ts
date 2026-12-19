import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildHeadlessChromeArgs,
  CdpClient,
  DEFAULT_CDP_TIMEOUT_MS,
  DEFAULT_CHROME_STARTUP_TIMEOUT_MS,
  findChromeExecutable,
  readChromeStderrTail,
  safeRemoveDir,
} from './helpers/headlessChrome';

describe('L1: Unified Headless Chrome Helper Contract', () => {
  const origChromePath = process.env.CHROME_PATH;

  afterEach(() => {
    if (origChromePath === undefined) {
      delete process.env.CHROME_PATH;
    } else {
      process.env.CHROME_PATH = origChromePath;
    }
  });

  it('builds consistent CI-safe Chrome args with 25s default timeouts', () => {
    expect(DEFAULT_CHROME_STARTUP_TIMEOUT_MS).toBe(25_000);
    expect(DEFAULT_CDP_TIMEOUT_MS).toBe(25_000);

    const args = buildHeadlessChromeArgs({
      cdpPort: 9222,
      userDataDir: '/tmp/pulse-hub-test-profile',
      windowSize: { width: 1440, height: 900 },
      extraArgs: ['--mute-audio'],
    });

    expect(args).toContain('--headless=new');
    expect(args).toContain('--no-sandbox');
    expect(args).toContain('--disable-gpu');
    expect(args).toContain('--disable-dev-shm-usage');
    expect(args).toContain('--remote-debugging-port=9222');
    expect(args).toContain('--user-data-dir=/tmp/pulse-hub-test-profile');
    expect(args).toContain('--window-size=1440,900');
    expect(args).toContain('--mute-audio');
    expect(args[args.length - 1]).toBe('about:blank');

    const linuxArgs = buildHeadlessChromeArgs({
      cdpPort: 9222,
      userDataDir: '/tmp/pulse-hub-test-profile',
      platform: 'linux',
    });
    expect(linuxArgs).toContain('--disable-accelerated-video-encode');
    expect(linuxArgs).toContain('--disable-accelerated-video-decode');
    expect(linuxArgs).toContain(
      '--disable-features=VaapiVideoEncoder,VaapiVideoDecoder,AcceleratedVideoEncoder',
    );

    const macArgs = buildHeadlessChromeArgs({
      cdpPort: 9222,
      userDataDir: '/tmp/pulse-hub-test-profile',
      platform: 'darwin',
    });
    expect(macArgs).not.toContain('--disable-accelerated-video-encode');
    expect(macArgs).not.toContain('--disable-accelerated-video-decode');
  });

  it('reads bounded Chrome stderr tail safely when log file exists or is missing', () => {
    expect(readChromeStderrTail('/tmp/pulse-hub-nonexistent-stderr.log')).toBe('');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-stderr-tail-'));
    const logPath = path.join(tmpDir, 'chrome-stderr.log');
    try {
      const lines = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`);
      fs.writeFileSync(logPath, lines.join('\n'), 'utf8');
      const tail = readChromeStderrTail(logPath, 5);
      expect(tail.split('\n')).toEqual(['line-36', 'line-37', 'line-38', 'line-39', 'line-40']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors valid CHROME_PATH overrides and ignores nonexistent overrides', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-chrome-path-'));
    const fakeBin = path.join(tmpDir, 'fake-chrome');
    fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');

    try {
      process.env.CHROME_PATH = fakeBin;
      expect(findChromeExecutable()).toBe(fakeBin);

      process.env.CHROME_PATH = path.join(tmpDir, 'does-not-exist');
      const fallback = findChromeExecutable();
      expect(fallback).not.toBe(process.env.CHROME_PATH);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retries transient ENOTEMPTY errors and cleans up without throwing on persistent lock', async () => {
    let attempts = 0;
    await safeRemoveDir('/tmp/transient-enotempty', 3, 1, () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('ENOTEMPTY: directory not empty') as NodeJS.ErrnoException;
        err.code = 'ENOTEMPTY';
        throw err;
      }
    });
    expect(attempts).toBe(3);

    let failingAttempts = 0;
    await expect(
      safeRemoveDir('/tmp/persistent-lock', 2, 1, () => {
        failingAttempts += 1;
        const err = new Error('EBUSY: resource busy') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }),
    ).resolves.toBeUndefined();
    expect(failingAttempts).toBe(3);
  });

  it('rejects CdpClient commands when disconnected without hanging', async () => {
    const client = new CdpClient('ws://127.0.0.1:1/devtools/page/missing', 200);
    await expect(client.send('Runtime.evaluate', { expression: '1+1' })).rejects.toThrow(
      /not connected/i,
    );
    client.close();
    await expect(client.connect()).rejects.toThrow(/already been closed/i);
  });

  it('forbids ad-hoc Chrome spawning or duplicated CDP boilerplate across tests/', () => {
    const testsRoot = path.join(process.cwd(), 'tests');
    const unitFiles = fs
      .readdirSync(testsRoot)
      .filter((name) => name.endsWith('.test.ts') && name !== 'headlessChrome.test.ts')
      .map((name) => path.join(testsRoot, name));
    const browserDir = path.join(testsRoot, 'browser');
    const browserFiles = fs.existsSync(browserDir)
      ? fs
          .readdirSync(browserDir)
          .filter((name) => name.endsWith('.test.ts'))
          .map((name) => path.join(browserDir, name))
      : [];

    for (const filePath of unitFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/headlessChrome|browserTestHarness|MiniCdpClient|TestCdpClient|findChromeExecutable|--headless=new/);
      expect(content).not.toMatch(/from\s+['"]node:child_process['"]/);
    }

    for (const filePath of browserFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('../helpers/headlessChrome');
      expect(content).toContain('../helpers/browserTestHarness');
      expect(content).not.toMatch(/MiniCdpClient|TestCdpClient|findChromeExecutable|--headless=new/);
      expect(content).not.toMatch(/from\s+['"]node:child_process['"]/);
    }
  });
});
