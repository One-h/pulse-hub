import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createServer, type PluginOption, type ViteDevServer } from 'vite';

export const DEFAULT_CHROME_STARTUP_TIMEOUT_MS = 25_000;
export const DEFAULT_CDP_TIMEOUT_MS = 25_000;
export const DEFAULT_PAGE_LOAD_TIMEOUT_MS = 15_000;
export const DEFAULT_VIEWPORT = {
  width: 1280,
  height: 800,
  deviceScaleFactor: 1,
} as const;

export const SHARED_CHROME_URL_ENV = 'PULSE_HUB_SHARED_CHROME_URL';
export const SHARED_CHROME_WS_ENV = 'PULSE_HUB_SHARED_CHROME_WS';
export const SHARED_CHROME_STDERR_LOG_ENV = 'PULSE_HUB_SHARED_CHROME_STDERR_LOG';
export const SHARED_VITE_CACHE_DIR_ENV = 'PULSE_HUB_VITE_CACHE_DIR';
export const REQUIRE_CHROME_ENV = 'PULSE_HUB_REQUIRE_CHROME';

const MAX_STDERR_LOG_BYTES = 64 * 1024;

export interface WindowSize {
  width: number;
  height: number;
}

export interface ViewportOptions {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

export interface BuildChromeArgsOptions {
  cdpPort?: number;
  userDataDir: string;
  windowSize?: WindowSize;
  extraArgs?: readonly string[];
  platform?: NodeJS.Platform;
}

export interface HeadlessChromeLaunchOptions {
  chromePath?: string;
  windowSize?: WindowSize;
  extraArgs?: readonly string[];
  startupTimeoutMs?: number;
  cdpTimeoutMs?: number;
}

export interface HeadlessBrowserHandle {
  cdpHttpUrl: string;
  browserWsUrl: string;
  userDataDir: string;
  stderrLogPath: string;
  launchArgs: readonly string[];
  close(): Promise<void>;
}

export interface HeadlessPageOptions {
  viewport?: ViewportOptions;
  cdpTimeoutMs?: number;
}

export interface NavigateOptions {
  timeoutMs?: number;
  waitAfterLoadMs?: number;
}

export interface ReloadOptions extends NavigateOptions {
  ignoreCache?: boolean;
}

export interface HeadlessPageSession {
  cdp: CdpClient;
  errors: string[];
  navigate(url: string, options?: NavigateOptions): Promise<void>;
  reload(options?: ReloadOptions): Promise<void>;
  evalJson<T>(expression: string, timeoutMs?: number): Promise<T>;
  waitFor<T>(expression: string, timeoutMs?: number, intervalMs?: number): Promise<T>;
  close(): Promise<void>;
}

export interface ViteTestServerOptions {
  plugins?: PluginOption[];
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

interface PendingCdpRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isChromeRequired(): boolean {
  const val = process.env[REQUIRE_CHROME_ENV];
  return val === '1' || val === 'true';
}

/**
 * Locate a local Chrome, Chromium, or Edge binary suitable for CDP headless automation.
 */
export function findChromeExecutable(): string | null {
  const envPath = process.env.CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
    const pwCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs
        .readdirSync(pwCache)
        .filter((d) => d.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(
            pwCache,
            dir,
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
          path.join(
            pwCache,
            dir,
            'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
          path.join(pwCache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        );
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    );
    const pwCache = path.join(os.homedir(), '.cache/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs
        .readdirSync(pwCache)
        .filter((d) => d.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const dir of dirs) {
        candidates.push(path.join(pwCache, dir, 'chrome-linux/chrome'));
      }
    }
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  }

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      return bin;
    }
  }
  return null;
}

/**
 * Build CI-safe Chrome launch flags with explicit headless, sandbox, and /dev/shm settings.
 * On Linux, disables hardware VA-API/accelerated video encode & decode so headless Chrome 159+
 * with `--disable-gpu` routes WebCodecs/MediaRecorder/<video> cleanly through software codecs
 * instead of stalling or crashing on missing native GPU handles.
 */
export function buildHeadlessChromeArgs(options: BuildChromeArgsOptions): string[] {
  const width = options.windowSize?.width ?? DEFAULT_VIEWPORT.width;
  const height = options.windowSize?.height ?? DEFAULT_VIEWPORT.height;
  const platform = options.platform ?? process.platform;
  const linuxMediaArgs =
    platform === 'linux'
      ? [
          '--disable-accelerated-video-encode',
          '--disable-accelerated-video-decode',
          '--disable-features=VaapiVideoEncoder,VaapiVideoDecoder,AcceleratedVideoEncoder',
        ]
      : [];
  return [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    ...linuxMediaArgs,
    `--remote-debugging-port=${options.cdpPort ?? 0}`,
    `--user-data-dir=${options.userDataDir}`,
    `--window-size=${width},${height}`,
    ...(options.extraArgs ?? []),
    'about:blank',
  ];
}

export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export async function waitForJson<T>(
  url: string,
  timeoutMs = DEFAULT_CHROME_STARTUP_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers: { connection: 'close' } });
      if (res.ok) {
        return (await res.json()) as T;
      }
    } catch {
      // retry until server starts listening
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms`);
}

/**
 * Best-effort recursive directory cleanup with backoff retries to avoid Linux ENOTEMPTY flakes.
 */
export async function safeRemoveDir(
  dirPath: string,
  retries = 6,
  baseDelayMs = 100,
  rmImpl: (target: string) => void = (target) => {
    fs.rmSync(target, { recursive: true, force: true });
  },
): Promise<void> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      rmImpl(dirPath);
      return;
    } catch {
      if (attempt === retries) {
        return;
      }
      await sleep(baseDelayMs * (attempt + 1));
    }
  }
}

export function readChromeStderrTail(
  logPath = process.env[SHARED_CHROME_STDERR_LOG_ENV],
  maxLines = 25,
): string {
  if (!logPath || !fs.existsSync(logPath)) {
    return '';
  }
  try {
    const raw = fs.readFileSync(logPath, 'utf8').trim();
    if (!raw) {
      return '';
    }
    const lines = raw.split(/\r?\n/);
    return lines.slice(-maxLines).join('\n');
  } catch {
    return '';
  }
}

export type CdpTimeoutDetailProvider = (
  method: string,
  params: Record<string, unknown>,
) => string | null;

/**
 * Lightweight WebSocket CDP client with per-command timeouts and safe disconnect cleanup.
 */
export class CdpClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCdpRequest>();
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private closed = false;

  constructor(
    private readonly wsUrl: string,
    private readonly defaultTimeoutMs = DEFAULT_CDP_TIMEOUT_MS,
    private readonly onTimeoutDetail?: CdpTimeoutDetailProvider,
  ) {}

  connect(timeoutMs = this.defaultTimeoutMs): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('CDP client has already been closed'));
    }

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore close error on timeout
        }
        reject(new Error(`CDP WebSocket connection timeout (${timeoutMs}ms): ${this.wsUrl}`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });

      ws.addEventListener('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`CDP WebSocket error: ${String(err)}`));
        }
      });

      ws.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`CDP WebSocket closed before open: ${this.wsUrl}`));
        }
        this.rejectAllPending(new Error('CDP WebSocket closed'));
      });

      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as CdpMessage;
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) {
            fn(msg.params);
          }
        }
      });
    });
  }

  on(method: string, fn: (params: unknown) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(fn);
    return () => this.off(method, fn);
  }

  once(method: string, fn: (params: unknown) => void): () => void {
    const wrapped = (params: unknown) => {
      this.off(method, wrapped);
      fn(params);
    };
    return this.on(method, wrapped);
  }

  off(method: string, fn: (params: unknown) => void): void {
    this.listeners.get(method)?.delete(fn);
  }

  send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<T> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP client is not connected (method: ${method})`));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        let detail = '';
        try {
          detail = this.onTimeoutDetail?.(method, params) ?? '';
        } catch {
          detail = '';
        }
        reject(
          new Error(
            `CDP timeout on ${method} after ${timeoutMs}ms${detail ? `\n${detail}` : ''}`,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        this.ws!.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  abortPending(err: Error): void {
    this.rejectAllPending(err);
  }

  close(): void {
    this.closed = true;
    this.rejectAllPending(new Error('CDP client closed'));
    this.listeners.clear();
    try {
      this.ws?.close();
    } catch {
      // ignore close errors during teardown
    }
    this.ws = null;
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }
}

async function waitForProcessExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return true;
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.removeListener('exit', onExit);
      resolve(proc.exitCode !== null || proc.signalCode !== null);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    proc.once('exit', onExit);
  });
}

async function terminateChromeProcess(
  proc: ChildProcess,
  browserWsUrl: string | null,
  userDataDir: string,
): Promise<void> {
  if (browserWsUrl && proc.exitCode === null && proc.signalCode === null) {
    const cdp = new CdpClient(browserWsUrl, 2500);
    try {
      await cdp.connect(2500);
      await cdp.send('Browser.close', {}, 2500);
    } catch {
      // fall through to signal termination
    } finally {
      cdp.close();
    }
    await waitForProcessExit(proc, 2500);
  }

  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore already exited
    }
    await waitForProcessExit(proc, 1500);
  }

  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore already exited
    }
    await waitForProcessExit(proc, 1000);
  }

  try {
    proc.stderr?.destroy();
  } catch {
    // ignore stream teardown errors
  }

  await safeRemoveDir(userDataDir);
}

function tryReadDevToolsActivePort(userDataDir: string): { port: number; wsPath: string } | null {
  const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
  if (!fs.existsSync(activePortFile)) {
    return null;
  }
  try {
    const lines = fs.readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/);
    const port = Number(lines[0]?.trim());
    const wsPath = lines[1]?.trim() ?? '';
    if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/devtools/')) {
      return { port, wsPath };
    }
  } catch {
    // file may still be flushing
  }
  return null;
}

async function waitForChromeEndpoint(
  proc: ChildProcess,
  userDataDir: string,
  stderrChunks: string[],
  timeoutMs: number,
): Promise<{ cdpHttpUrl: string; browserWsUrl: string }> {
  const deadline = Date.now() + timeoutMs;
  let discoveredPort: number | null = null;
  let earlyExitError: Error | null = null;

  const parseStderrPort = () => {
    const combined = stderrChunks.join('');
    const match = combined.match(
      /DevTools listening on ws:\/\/(?:\[::1\]|127\.0\.0\.1|localhost):(\d+)(\/devtools\/browser\/[^\s]+)/,
    );
    if (match) {
      discoveredPort = Number(match[1]);
    }
  };

  const onStderrData = (chunk: Buffer | string) => {
    stderrChunks.push(String(chunk));
    if (stderrChunks.length > 50) {
      stderrChunks.shift();
    }
    parseStderrPort();
  };

  const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
    const stderrTail = stderrChunks.join('').trim();
    earlyExitError = new Error(
      `Headless Chrome exited before CDP became ready (code=${String(code)}, signal=${String(signal)})${
        stderrTail ? `\n${stderrTail}` : ''
      }`,
    );
  };

  const onProcError = (err: Error) => {
    earlyExitError = err;
  };

  proc.stderr?.on('data', onStderrData);
  proc.once('exit', onEarlyExit);
  proc.once('error', onProcError);

  try {
    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw earlyExitError;
      }

      if (!discoveredPort) {
        parseStderrPort();
      }
      if (!discoveredPort) {
        const fromFile = tryReadDevToolsActivePort(userDataDir);
        if (fromFile) {
          discoveredPort = fromFile.port;
        }
      }

      if (discoveredPort) {
        const cdpHttpUrl = `http://127.0.0.1:${discoveredPort}`;
        try {
          const res = await fetch(`${cdpHttpUrl}/json/version`, {
            headers: { connection: 'close' },
          });
          if (res.ok) {
            const info = (await res.json()) as { webSocketDebuggerUrl?: string };
            if (info.webSocketDebuggerUrl) {
              return { cdpHttpUrl, browserWsUrl: info.webSocketDebuggerUrl };
            }
          }
        } catch {
          // endpoint not ready yet
        }
      }

      await sleep(60);
    }

    const stderrTail = stderrChunks.join('').trim();
    throw new Error(
      `Timed out waiting ${timeoutMs}ms for headless Chrome CDP endpoint${
        stderrTail ? `\n${stderrTail}` : ''
      }`,
    );
  } finally {
    proc.stderr?.off('data', onStderrData);
    proc.off('exit', onEarlyExit);
    proc.off('error', onProcError);
  }
}

function attachChromeStderrRecorder(
  proc: ChildProcess,
  stderrLogPath: string,
  initialChunks: readonly string[],
): () => void {
  let buffer = initialChunks.join('');
  if (buffer.length > MAX_STDERR_LOG_BYTES) {
    buffer = buffer.slice(-MAX_STDERR_LOG_BYTES);
  }
  const flush = () => {
    try {
      fs.writeFileSync(stderrLogPath, buffer, 'utf8');
    } catch {
      // Ignore transient write failures during teardown
    }
  };
  if (buffer) {
    flush();
  }
  const onData = (chunk: Buffer | string) => {
    buffer += String(chunk);
    if (buffer.length > MAX_STDERR_LOG_BYTES) {
      buffer = buffer.slice(-MAX_STDERR_LOG_BYTES);
    }
    flush();
  };
  proc.stderr?.on('data', onData);
  return () => {
    proc.stderr?.off('data', onData);
  };
}

/**
 * Launch a single headless Chrome instance with CI-safe flags and guaranteed leak-free cleanup.
 */
export async function launchHeadlessChrome(
  options: HeadlessChromeLaunchOptions = {},
): Promise<HeadlessBrowserHandle> {
  const chromeBin = options.chromePath ?? findChromeExecutable();
  if (!chromeBin) {
    throw new Error('No Chrome/Chromium executable found. Set CHROME_PATH or install Chrome.');
  }

  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_CHROME_STARTUP_TIMEOUT_MS;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-chrome-'));
  const stderrLogPath = path.join(userDataDir, 'chrome-stderr.log');
  const args = buildHeadlessChromeArgs({
    cdpPort: 0,
    userDataDir,
    windowSize: options.windowSize,
    extraArgs: options.extraArgs,
  });

  const proc = spawn(chromeBin, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const stderrChunks: string[] = [];

  let browserWsUrl: string | null = null;
  let cdpHttpUrl: string;
  try {
    const endpoint = await waitForChromeEndpoint(proc, userDataDir, stderrChunks, startupTimeoutMs);
    cdpHttpUrl = endpoint.cdpHttpUrl;
    browserWsUrl = endpoint.browserWsUrl;
  } catch (err) {
    await terminateChromeProcess(proc, browserWsUrl, userDataDir);
    throw err;
  }

  const detachStderrRecorder = attachChromeStderrRecorder(proc, stderrLogPath, stderrChunks);

  let closePromise: Promise<void> | null = null;
  return {
    cdpHttpUrl,
    browserWsUrl,
    userDataDir,
    stderrLogPath,
    launchArgs: args,
    close(): Promise<void> {
      if (!closePromise) {
        detachStderrRecorder();
        closePromise = terminateChromeProcess(proc, browserWsUrl, userDataDir);
      }
      return closePromise;
    },
  };
}

let localSharedBrowserPromise: Promise<HeadlessBrowserHandle> | null = null;

async function ensureSharedBrowserEndpoint(
  startupTimeoutMs = DEFAULT_CHROME_STARTUP_TIMEOUT_MS,
): Promise<{ cdpHttpUrl: string; browserWsUrl: string }> {
  const externalHttpUrl = process.env[SHARED_CHROME_URL_ENV];
  if (externalHttpUrl) {
    const externalWsUrl = process.env[SHARED_CHROME_WS_ENV];
    if (externalWsUrl) {
      return { cdpHttpUrl: externalHttpUrl, browserWsUrl: externalWsUrl };
    }
    const version = await waitForJson<{ webSocketDebuggerUrl?: string }>(
      `${externalHttpUrl}/json/version`,
      startupTimeoutMs,
    );
    if (!version.webSocketDebuggerUrl) {
      throw new Error(`Shared Chrome missing webSocketDebuggerUrl at ${externalHttpUrl}`);
    }
    return { cdpHttpUrl: externalHttpUrl, browserWsUrl: version.webSocketDebuggerUrl };
  }

  if (!localSharedBrowserPromise) {
    localSharedBrowserPromise = launchHeadlessChrome({ startupTimeoutMs })
      .then((handle) => {
        if (!process.env[SHARED_CHROME_STDERR_LOG_ENV]) {
          process.env[SHARED_CHROME_STDERR_LOG_ENV] = handle.stderrLogPath;
        }
        return handle;
      })
      .catch((err) => {
        localSharedBrowserPromise = null;
        throw err;
      });
  }
  const handle = await localSharedBrowserPromise;
  return { cdpHttpUrl: handle.cdpHttpUrl, browserWsUrl: handle.browserWsUrl };
}

/**
 * Close any process-local shared Chrome launched outside Vitest globalSetup.
 */
export async function closeLocalSharedHeadlessBrowser(): Promise<void> {
  const current = localSharedBrowserPromise;
  localSharedBrowserPromise = null;
  if (!current) {
    return;
  }
  const handle = await current.catch(() => null);
  if (handle) {
    await handle.close();
  }
}

/**
 * Open an isolated incognito BrowserContext + page on the shared headless Chrome instance.
 */
export async function openHeadlessPage(
  options: HeadlessPageOptions = {},
): Promise<HeadlessPageSession> {
  const cdpTimeoutMs = options.cdpTimeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;
  const viewport = {
    width: options.viewport?.width ?? DEFAULT_VIEWPORT.width,
    height: options.viewport?.height ?? DEFAULT_VIEWPORT.height,
    deviceScaleFactor: options.viewport?.deviceScaleFactor ?? DEFAULT_VIEWPORT.deviceScaleFactor,
  };

  const { browserWsUrl } = await ensureSharedBrowserEndpoint();
  const browserCdp = new CdpClient(browserWsUrl, cdpTimeoutMs);
  await browserCdp.connect(cdpTimeoutMs);

  let browserContextId: string | null = null;
  let targetId: string | null = null;
  let pageCdp: CdpClient | null = null;

  const cleanupResources = async () => {
    pageCdp?.close();
    pageCdp = null;
    if (targetId) {
      await browserCdp.send('Target.closeTarget', { targetId }, 5000).catch(() => {});
      targetId = null;
    }
    if (browserContextId) {
      await browserCdp
        .send('Target.disposeBrowserContext', { browserContextId }, 5000)
        .catch(() => {});
      browserContextId = null;
    }
    browserCdp.close();
  };

  try {
    const ctxRes = await browserCdp.send<{ browserContextId: string }>(
      'Target.createBrowserContext',
      {},
      cdpTimeoutMs,
    );
    browserContextId = ctxRes.browserContextId;

    const targetRes = await browserCdp.send<{ targetId: string }>(
      'Target.createTarget',
      { url: 'about:blank', browserContextId },
      cdpTimeoutMs,
    );
    targetId = targetRes.targetId;

    const parsedBrowserWs = new URL(browserWsUrl);
    const pageWsUrl = `${parsedBrowserWs.protocol}//${parsedBrowserWs.host}/devtools/page/${targetId}`;
    const errors: string[] = [];
    pageCdp = new CdpClient(pageWsUrl, cdpTimeoutMs, (method, params) => {
      const parts: string[] = [];
      if (method === 'Runtime.evaluate' && typeof params.expression === 'string') {
        const compact = params.expression.replace(/\s+/g, ' ').trim();
        parts.push(`expression: ${compact.slice(0, 220)}${compact.length > 220 ? '…' : ''}`);
      }
      if (errors.length > 0) {
        parts.push(`pageErrors (${errors.length}): ${errors.slice(-5).join(' | ')}`);
      }
      const stderrTail = readChromeStderrTail();
      if (stderrTail) {
        parts.push(`chromeStderrTail:\n${stderrTail}`);
      }
      return parts.length > 0 ? parts.join('\n') : null;
    });
    await pageCdp.connect(cdpTimeoutMs);

    await pageCdp.send('Page.enable');
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Inspector.enable').catch(() => {});
    const overrideLocale = process.env.PULSE_HUB_BROWSER_TEST_LOCALE?.trim();
    if (overrideLocale) {
      await pageCdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          Object.defineProperty(navigator, 'language', {
            configurable: true,
            get: () => ${JSON.stringify(overrideLocale)},
          });
          Object.defineProperty(navigator, 'languages', {
            configurable: true,
            get: () => [${JSON.stringify(overrideLocale)}],
          });
        })();`,
      });
    }
    await pageCdp.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor,
      mobile: false,
    });
    const activePageCdp = pageCdp;

    activePageCdp.on('Inspector.targetCrashed', () => {
      const stderrTail = readChromeStderrTail();
      const message = `Headless Chrome page target crashed${stderrTail ? `\nchromeStderrTail:\n${stderrTail}` : ''}`;
      errors.push(`targetCrashed: ${message}`);
      activePageCdp.abortPending(new Error(message));
    });

    activePageCdp.on('Runtime.exceptionThrown', (params) => {
      const p = params as {
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      };
      const detail =
        p.exceptionDetails?.exception?.description ||
        p.exceptionDetails?.text ||
        'Uncaught exception';
      errors.push(`exception: ${detail}`);
    });

    activePageCdp.on('Runtime.consoleAPICalled', (params) => {
      const p = params as {
        type?: string;
        args?: Array<{ value?: unknown; description?: string }>;
      };
      if (p.type === 'error') {
        const text = (p.args ?? [])
          .map((arg) => String(arg.value ?? arg.description ?? ''))
          .join(' ');
        errors.push(`console.error: ${text}`);
      }
    });

    const waitForLoadCommand = async (
      command: () => Promise<void>,
      navOpts: NavigateOptions = {},
    ): Promise<void> => {
      const timeoutMs = navOpts.timeoutMs ?? DEFAULT_PAGE_LOAD_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe = () => {};

      const loadDone = new Promise<void>((resolve) => {
        unsubscribe = activePageCdp.once('Page.loadEventFired', () => resolve());
        timer = setTimeout(resolve, timeoutMs);
      });

      try {
        await command();
        await loadDone;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        unsubscribe();
      }

      if (navOpts.waitAfterLoadMs && navOpts.waitAfterLoadMs > 0) {
        await sleep(navOpts.waitAfterLoadMs);
      }
    };

    const navigate = (url: string, navOptions: NavigateOptions = {}): Promise<void> =>
      waitForLoadCommand(async () => {
        const timeoutMs = navOptions.timeoutMs ?? DEFAULT_PAGE_LOAD_TIMEOUT_MS;
        const navRes = await activePageCdp.send<{ errorText?: string }>(
          'Page.navigate',
          { url },
          timeoutMs,
        );
        if (navRes?.errorText) {
          throw new Error(`Navigation failed for ${url}: ${navRes.errorText}`);
        }
      }, navOptions);

    const reload = (reloadOptions: ReloadOptions = {}): Promise<void> =>
      waitForLoadCommand(async () => {
        const timeoutMs = reloadOptions.timeoutMs ?? DEFAULT_PAGE_LOAD_TIMEOUT_MS;
        await activePageCdp.send(
          'Page.reload',
          { ignoreCache: reloadOptions.ignoreCache ?? true },
          timeoutMs,
        );
      }, reloadOptions);

    const evalJson = async <T>(expression: string, timeoutMs = cdpTimeoutMs): Promise<T> => {
      const res = await activePageCdp.send<{
        result?: { value?: T };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(
        'Runtime.evaluate',
        {
          expression,
          awaitPromise: true,
          returnByValue: true,
        },
        timeoutMs,
      );
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text ||
            'Page evaluation failed',
        );
      }
      return res.result?.value as T;
    };

    const waitFor = async <T>(
      expression: string,
      timeoutMs = DEFAULT_PAGE_LOAD_TIMEOUT_MS,
      intervalMs = 80,
    ): Promise<T> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const val = await evalJson<T>(expression, timeoutMs);
        if (val) {
          return val;
        }
        await sleep(intervalMs);
      }
      throw new Error(`Timed out waiting for browser condition after ${timeoutMs}ms: ${expression}`);
    };

    let closePromise: Promise<void> | null = null;
    return {
      cdp: activePageCdp,
      errors,
      navigate,
      reload,
      evalJson,
      waitFor,
      close(): Promise<void> {
        if (!closePromise) {
          closePromise = cleanupResources();
        }
        return closePromise;
      },
    };
  } catch (err) {
    await cleanupResources();
    throw err;
  }
}

/**
 * Run a browser test callback with an isolated headless Chrome page and guaranteed teardown.
 */
export async function withHeadlessPage<T>(
  fn: (page: HeadlessPageSession) => Promise<T>,
  options: HeadlessPageOptions = {},
): Promise<T> {
  const page = await openHeadlessPage(options);
  try {
    return await fn(page);
  } finally {
    await page.close();
  }
}

/**
 * Start a Vite dev server on an ephemeral localhost port with managed cache cleanup.
 */
export async function withViteTestServer<T>(
  fn: (baseUrl: string, server: ViteDevServer) => Promise<T>,
  options: ViteTestServerOptions = {},
): Promise<T> {
  const sharedCacheDir = process.env[SHARED_VITE_CACHE_DIR_ENV];
  const ownedCacheDir = sharedCacheDir
    ? null
    : fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-vite-cache-'));
  const cacheDir = sharedCacheDir ?? ownedCacheDir!;

  const server = await createServer({
    root: process.cwd(),
    cacheDir,
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      watch: null,
    },
    plugins: options.plugins,
  });

  try {
    await server.listen();
    const address = server.httpServer?.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    if (!port) {
      throw new Error('Failed to determine bound Vite dev server port');
    }
    return await fn(`http://127.0.0.1:${port}`, server);
  } finally {
    if (server.httpServer && 'closeAllConnections' in server.httpServer) {
      server.httpServer.closeAllConnections();
    }
    await server.close();
    if (ownedCacheDir) {
      await safeRemoveDir(ownedCacheDir);
    }
  }
}
