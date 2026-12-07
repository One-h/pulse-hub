/* global fetch, WebSocket, setTimeout, clearTimeout, Buffer */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const USAGE = `Usage: pnpm evidence:capture -- --out <path.png> [options]

Options:
  --out <path>          Output PNG path (required, e.g. test-results/issue-25-overview.png; do not commit to git)
  --url <url>           Attach to an already running URL instead of starting vite preview
  --width <px>          Viewport width (default: 1280)
  --height <px>         Viewport height (default: 800)
  --dpr <n>             Device scale factor (default: 2)
  --wait <ms>           Wait after load before interactions/capture (default: 1200)
  --theme <id>          Pre-select theme via localStorage (obsidian|paper|warm-sand|graphite)
  --click <selector>    Click a CSS selector before capture (repeatable)
  --eval <js>           Evaluate a JS expression before capture (repeatable)
  --allow-errors        Do not exit non-zero if console/page errors occur
  --help                Show this help

Attach captured evidence to a PR with native gh --attach (requires gh v2.106+; never commit to git;
relative references like ![alt](./test-results/issue-25-overview.png) in --body-file are rewritten to user-attachments URLs):
  gh pr create --body-file pr.md --attach './test-results/issue-25-overview.png#Overview'
  gh pr edit <pr-number> --attach './test-results/issue-25-overview.png#Overview'
  gh pr comment <pr-number> --attach './test-results/issue-25-overview.png#Overview'
`;

function parseArgs(argv) {
  const opts = {
    out: '',
    url: '',
    width: 1280,
    height: 800,
    dpr: 2,
    wait: 1200,
    theme: '',
    clicks: [],
    evals: [],
    allowErrors: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--allow-errors') {
      opts.allowErrors = true;
    } else if (arg === '--out') {
      opts.out = argv[++i] ?? '';
    } else if (arg === '--url') {
      opts.url = argv[++i] ?? '';
    } else if (arg === '--width') {
      opts.width = Number(argv[++i] ?? 1280);
    } else if (arg === '--height') {
      opts.height = Number(argv[++i] ?? 800);
    } else if (arg === '--dpr') {
      opts.dpr = Number(argv[++i] ?? 2);
    } else if (arg === '--wait') {
      opts.wait = Number(argv[++i] ?? 1200);
    } else if (arg === '--theme') {
      opts.theme = argv[++i] ?? '';
    } else if (arg === '--click') {
      opts.clicks.push(argv[++i] ?? '');
    } else if (arg === '--eval') {
      opts.evals.push(argv[++i] ?? '');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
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

function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
    const pwCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(pwCache, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
          path.join(pwCache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        );
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
    const pwCache = path.join(os.homedir(), '.cache/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const dir of dirs) {
        candidates.push(path.join(pwCache, dir, 'chrome-linux/chrome'));
      }
    }
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  }

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('No Chrome/Chromium executable found. Set CHROME_PATH or install Chrome.');
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for HTTP server at ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method) ?? [];
          for (const fn of handlers) fn(msg.params);
        }
      });
    });
  }

  on(method, fn) {
    const list = this.listeners.get(method) ?? [];
    list.push(fn);
    this.listeners.set(method, list);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function startVitePreview(port) {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(distDir)) {
    throw new Error('dist/ not found. Run `pnpm build` before `pnpm evidence:capture`.');
  }
  const child = spawn(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { stdio: 'ignore' },
  );
  await waitForHttp(`http://127.0.0.1:${port}`);
  return child;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (!opts.out) {
    console.error(USAGE);
    process.exit(1);
  }

  const chromeBin = findChromeExecutable();
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-evidence-'));

  let previewProc = null;
  let targetUrl = opts.url;
  let chromeProc = null;
  let cdp = null;

  try {
    if (!targetUrl) {
      const previewPort = await getFreePort();
      previewProc = await startVitePreview(previewPort);
      targetUrl = `http://127.0.0.1:${previewPort}`;
    }

    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        `--window-size=${opts.width},${opts.height}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
    const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error('Failed to acquire headless Chrome page target');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const errors = [];
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Uncaught exception';
      errors.push(`pageerror: ${desc}`);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        errors.push(`console.error: ${text}`);
      }
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width,
      height: opts.height,
      deviceScaleFactor: opts.dpr,
      mobile: false,
    });

    const loadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: targetUrl });
    await Promise.race([loadDone, sleep(10000)]);

    if (opts.theme) {
      await cdp.send('Runtime.evaluate', {
        expression: `localStorage.setItem('pulse-hub:theme', ${JSON.stringify(opts.theme)});`,
      });
      const reloadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
      await cdp.send('Page.reload', { ignoreCache: true });
      await Promise.race([reloadDone, sleep(10000)]);
    }

    await sleep(opts.wait);

    for (const selector of opts.clicks) {
      const res = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { ok: false, reason: 'Selector not found: ' + ${JSON.stringify(selector)} };
          el.click();
          return { ok: true };
        })()`,
        returnByValue: true,
      });
      const val = res.result?.value;
      if (!val?.ok) throw new Error(val?.reason || `Click failed for ${selector}`);
      await sleep(350);
    }

    for (const expr of opts.evals) {
      const res = await cdp.send('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(`Eval failed: ${res.exceptionDetails.text}`);
      }
      await sleep(250);
    }

    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.resolve(process.cwd(), opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));

    console.log(
      `Captured ${opts.out} (${opts.width}x${opts.height}@${opts.dpr}x, errors=${errors.length})`,
    );
    if (errors.length > 0) {
      for (const err of errors) console.error(`  - ${err}`);
      if (!opts.allowErrors) {
        process.exitCode = 1;
      }
    }
  } finally {
    cdp?.close();
    chromeProc?.kill('SIGTERM');
    previewProc?.kill('SIGTERM');
    await sleep(200);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Chrome may still be releasing lock files; OS tmpdir will reclaim
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
