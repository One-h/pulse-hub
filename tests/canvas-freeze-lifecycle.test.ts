import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import {
  shouldFreezeBeforeWorkerTeardown,
  transitionFreezeOnClick,
  transitionFreezeOnPoolEvict,
  transitionFreezeOnStateChange,
  transitionFreezeOnWindowVisibility,
} from '../src/canvas-runtime/canvasWorkerLifecycle';
import {
  CanvasWorkerPool,
  MAX_ACTIVE_CANVAS_WORKERS,
} from '../src/canvas-runtime/CanvasWorkerPool';
import { FrameBudgetController } from '../src/canvas-runtime/FrameBudgetController';
import { CanvasCard } from '../src/components/CanvasCard';
import { THEMES } from '../src/theme/tokens';
import { BUILTIN_WIDGET_CATALOG } from '../src/widgets/builtinCatalog';

function findChromeExecutable(): string | null {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else if (process.platform === 'linux') {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    );
  }
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function getFreePort(): Promise<number> {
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

async function waitForJson<T>(url: string, timeoutMs = 25000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()) as T;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class MiniCdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Map<string, Array<(p: unknown) => void>>();

  constructor(private readonly wsUrl: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id && this.pending.has(msg.id)) {
          const item = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) item.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else item.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) {
            fn(msg.params);
          }
        }
      });
    });
  }

  on(method: string, fn: (params: unknown) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function evalInPage<T>(cdp: MiniCdpClient, expression: string): Promise<T> {
  const res = (await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Page eval failed',
    );
  }
  return res.result?.value as T;
}

describe('L1: CanvasCard Freeze/Unfreeze & Teardown Snapshot State Machine', () => {
  it('restores hidden-frozen cards on visibility restore while keeping LRU-frozen cards dormant', () => {
    expect(transitionFreezeOnWindowVisibility('none', true)).toBe('hidden');
    expect(transitionFreezeOnWindowVisibility('hidden', false)).toBe('none');

    // LRU-frozen card must not thrash or auto-thaw just because window is visible
    expect(transitionFreezeOnPoolEvict('none', false)).toBe('lru');
    expect(transitionFreezeOnWindowVisibility('lru', true)).toBe('lru');
    expect(transitionFreezeOnWindowVisibility('lru', false)).toBe('lru');
  });

  it('allows click or state update to thaw only when window is visible', () => {
    expect(transitionFreezeOnClick('lru', false)).toBe('none');
    expect(transitionFreezeOnClick('hidden', false)).toBe('none');
    expect(transitionFreezeOnClick('hidden', true)).toBe('hidden');

    expect(transitionFreezeOnStateChange('lru', false)).toBe('none');
    expect(transitionFreezeOnStateChange('hidden', true)).toBe('hidden');
  });

  it('requests a snapshot before worker teardown when freezing active cards on hide', () => {
    expect(shouldFreezeBeforeWorkerTeardown(true, 'none', true)).toBe(true);
    expect(shouldFreezeBeforeWorkerTeardown(false, 'lru', true)).toBe(true);
    expect(shouldFreezeBeforeWorkerTeardown(false, 'none', true)).toBe(false);
    expect(shouldFreezeBeforeWorkerTeardown(true, 'hidden', false)).toBe(false);
  });

  it('renders CanvasCard frozen attribute strictly according to windowHidden and coordinates pool + budget', () => {
    const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const visibleMarkup = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 340,
        height: 200,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: false,
        lowPower: false,
      }),
    );
    expect(visibleMarkup).toContain('data-worker-frozen="false"');

    const hiddenMarkup = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 340,
        height: 200,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: true,
        lowPower: true,
      }),
    );
    expect(hiddenMarkup).toContain('data-worker-frozen="true"');
    expect(hiddenMarkup).toContain('FROZEN · 0 FPS');

    const pool = new CanvasWorkerPool(MAX_ACTIVE_CANVAS_WORKERS);
    const budget = new FrameBudgetController();
    const freezeSpy = vi.fn();
    pool.register('com.pulsehub.focus-clock', { requestFreeze: freezeSpy, terminate: vi.fn() }, vi.fn());
    budget.wake();
    expect(budget.getEffectiveFps()).toBe(60);

    pool.freezeAll();
    budget.setWindowHidden(true);
    expect(freezeSpy).toHaveBeenCalledTimes(1);
    expect(budget.getEffectiveFps()).toBe(0);

    budget.setWindowHidden(false);
    budget.wake();
    expect(budget.getEffectiveFps()).toBe(60);
  });
});

describe('L2/L3: Real Browser CanvasWorker Freeze/Unfreeze & Snapshot E2E (Issue #47)', () => {
  const chromeBin = findChromeExecutable();
  const maybeIt = chromeBin ? it : it.skip;

  maybeIt(
    'renders Focus Timer & CPU Pulse Radar non-blank, preserves snapshot on hide, thaws cleanly on visible, and supports LRU click-to-thaw',
    async () => {
      const port = await getFreePort();
      const lruHarnessHtml = `<!doctype html>
<html>
  <body>
    <div id="lru-root"></div>
    <script type="module">
      import React, { useState } from 'react';
      import ReactDOM from 'react-dom/client';
      import { CanvasCard } from '/src/components/CanvasCard.tsx';
      import { THEMES } from '/src/theme/tokens.ts';
      import { BUILTIN_WIDGET_CATALOG } from '/src/widgets/builtinCatalog.ts';

      const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar');
      const focus = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.focus-clock');

      const CARDS = Array.from({ length: 6 }, (_, i) => ({
        id: 'lru-card-' + (i + 1),
        code: i % 2 === 0 ? radar.package.viewJs : focus.package.viewJs,
        state: i % 2 === 0
          ? { title: 'CPU #' + (i + 1), value: 30 + i * 5, history: [12, 24, 38, 30 + i * 5] }
          : { mode: 'focus', label: 'Session #' + (i + 1), remainingSec: 900, totalSec: 1500, progress: 0.4, cycle: 2 },
      }));

      function Harness() {
        const [hidden, setHidden] = useState(false);
        window.__setHarnessHidden = (next) => setHidden(Boolean(next));
        return React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
          CARDS.map((card) =>
            React.createElement(
              'div',
              { key: card.id, 'data-harness-id': card.id, style: { width: 320, height: 180 } },
              React.createElement(CanvasCard, {
                widgetId: card.id,
                code: card.code,
                width: 320,
                height: 180,
                state: card.state,
                tokens: THEMES.obsidian,
                windowHidden: hidden,
                lowPower: false,
              }),
            ),
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('lru-root')).render(
        React.createElement(React.StrictMode, null, React.createElement(Harness)),
      );
    </script>
  </body>
</html>`;

      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-issue47-e2e-'));
      const viteCacheDir = path.join(userDataDir, 'vite-cache');
      const viteServer: ViteDevServer = await createServer({
        root: process.cwd(),
        cacheDir: viteCacheDir,
        logLevel: 'silent',
        server: {
          host: '127.0.0.1',
          port,
          strictPort: true,
        },
        plugins: [
          {
            name: 'issue-47-lru-harness',
            configureServer(server) {
              server.middlewares.use('/__issue47_lru.html', async (req, res, next) => {
                if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                  next();
                  return;
                }
                const html = await server.transformIndexHtml('/__issue47_lru.html', lruHarnessHtml);
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(html);
              });
            },
          },
        ],
      });

      const cdpPort = await getFreePort();
      let chromeProc: ChildProcess | null = null;
      let cdp: MiniCdpClient | null = null;

      try {
        await viteServer.listen();
        const baseUrl = `http://127.0.0.1:${port}`;

        chromeProc = spawn(
          chromeBin!,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,800',
            'about:blank',
          ],
          { stdio: 'ignore' },
        );

        await waitForJson<unknown[]>(`http://127.0.0.1:${cdpPort}/json/list`, 25000);
        const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
          (r) => r.json() as Promise<Array<{ type: string; webSocketDebuggerUrl?: string }>>,
        );
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (!page?.webSocketDebuggerUrl) throw new Error('Missing CDP page target');

        cdp = new MiniCdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        const errors: string[] = [];
        cdp.on('Runtime.exceptionThrown', (params) => {
          const p = params as { exceptionDetails?: { text?: string; exception?: { description?: string } } };
          errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception');
        });
        cdp.on('Runtime.consoleAPICalled', (params) => {
          const p = params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
          if (p.type === 'error') {
            errors.push((p.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
          }
        });

        // --- Part A: Full App.tsx visibilitychange hide -> freeze -> unhide flow ---
        const loadAppDone = new Promise<void>((resolve) => cdp!.on('Page.loadEventFired', () => resolve()));
        await cdp.send('Page.navigate', { url: `${baseUrl}/` });
        await Promise.race([loadAppDone, new Promise((r) => setTimeout(r, 8000))]);

        // Install Focus Timer & Clock alongside default CPU Pulse Radar via BottomDock UI
        await evalInPage(
          cdp,
          `(async () => {
            const waitFor = async (fn, ms = 6000) => {
              const end = Date.now() + ms;
              while (Date.now() < end) {
                const v = fn();
                if (v) return v;
                await new Promise((r) => setTimeout(r, 50));
              }
              throw new Error('Timed out waiting in App UI');
            };
            const addBtn = await waitFor(() => document.querySelector('button.canvas-add-card-btn'));
            addBtn.click();
            const focusRowBtn = await waitFor(() => {
              const rows = Array.from(document.querySelectorAll('.canvas-popover-row'));
              const focusRow = rows.find((r) => r.textContent && r.textContent.includes('专注番茄钟与工作室时钟'));
              return focusRow ? focusRow.querySelector('button') : null;
            });
            focusRowBtn.click();
            await waitFor(() => document.querySelector('[data-widget-id="com.pulsehub.focus-clock"] canvas'));
            await waitFor(() => document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"] canvas'));
            return true;
          })()`,
        );

        const inspectScript = `(ids) => {
          const inspectCard = (selector) => {
            const root = document.querySelector(selector);
            const wrap = root?.querySelector('.canvas-card-wrap');
            const pill = root?.querySelector('.canvas-fps-pill');
            const canvas = root?.querySelector('canvas');
            if (!wrap || !pill || !canvas) {
              return { missing: true, html: root?.innerHTML ?? null, bodyLen: document.body.innerHTML.length, bodyText: document.body.innerText.slice(0, 200) };
            }
            const probe = document.createElement('canvas');
            probe.width = Math.max(1, Math.min(canvas.width || 320, 340));
            probe.height = Math.max(1, Math.min(canvas.height || 200, 220));
            const ctx = probe.getContext('2d');
            ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
            const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
            let nonTransparent = 0;
            let distinct = 0;
            const r0 = data[0], g0 = data[1], b0 = data[2];
            for (let i = 0; i < data.length; i += 4) {
              if (data[i + 3] > 0) nonTransparent++;
              if (Math.abs(data[i] - r0) > 6 || Math.abs(data[i + 1] - g0) > 6 || Math.abs(data[i + 2] - b0) > 6) {
                distinct++;
              }
            }
            return {
              frozen: wrap.getAttribute('data-worker-frozen'),
              pill: pill.textContent?.trim() ?? '',
              nonTransparent,
              distinct,
            };
          };
          return Object.fromEntries(ids.map((id) => [id, inspectCard('[data-widget-id="' + id + '"]')]));
        }`;

        // Wait until both cards render real graphics and settle to 0 FPS (not FROZEN)
        const initialCards = await evalInPage<
          Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
        >(
          cdp,
          `(async () => {
            const inspect = ${inspectScript};
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
              const radar = snap['com.pulsehub.pulse-radar'];
              const focus = snap['com.pulsehub.focus-clock'];
              if (
                radar && focus &&
                radar.frozen === 'false' && focus.frozen === 'false' &&
                radar.pill === '0 FPS' && focus.pill === '0 FPS' &&
                radar.distinct > 200 && focus.distinct > 200
              ) {
                return snap;
              }
              await new Promise((r) => setTimeout(r, 80));
            }
            return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
          })()`,
        );

        expect(initialCards['com.pulsehub.pulse-radar']?.frozen).toBe('false');
        expect(initialCards['com.pulsehub.pulse-radar']?.pill).toBe('0 FPS');
        expect(initialCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
        expect(initialCards['com.pulsehub.focus-clock']?.frozen).toBe('false');
        expect(initialCards['com.pulsehub.focus-clock']?.pill).toBe('0 FPS');
        expect(initialCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

        // Hide document -> must freeze BOTH cards AND preserve non-blank frozenBitmap snapshots!
        const frozenCards = await evalInPage<
          Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
        >(
          cdp,
          `(async () => {
            let mockHidden = true;
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => mockHidden });
            window.__setMockHidden = (v) => { mockHidden = v; };
            document.dispatchEvent(new Event('visibilitychange'));

            const inspect = ${inspectScript};
            const deadline = Date.now() + 4000;
            while (Date.now() < deadline) {
              const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
              const r = snap['com.pulsehub.pulse-radar'];
              const f = snap['com.pulsehub.focus-clock'];
              if (r && f && r.frozen === 'true' && f.frozen === 'true' && r.distinct > 200 && f.distinct > 200) {
                return snap;
              }
              await new Promise((r) => setTimeout(r, 60));
            }
            return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
          })()`,
        );

        expect(errors).toEqual([]);
        expect(frozenCards['com.pulsehub.pulse-radar']).toMatchObject({
          frozen: 'true',
          pill: 'FROZEN · 0 FPS',
        });
        expect(frozenCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
        expect(frozenCards['com.pulsehub.focus-clock']).toMatchObject({
          frozen: 'true',
          pill: 'FROZEN · 0 FPS',
        });
        expect(frozenCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

        // Restore visibility -> both cards must unfreeze, re-render non-blank pixels, and settle to 0 FPS
        const restoredCards = await evalInPage<
          Record<string, { frozen: string; pill: string; nonTransparent: number; distinct: number }>
        >(
          cdp,
          `(async () => {
            window.__setMockHidden(false);
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));

            const inspect = ${inspectScript};
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              const snap = inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
              const r = snap['com.pulsehub.pulse-radar'];
              const f = snap['com.pulsehub.focus-clock'];
              if (
                r && f &&
                r.frozen === 'false' && f.frozen === 'false' &&
                r.pill === '0 FPS' && f.pill === '0 FPS' &&
                r.distinct > 200 && f.distinct > 200
              ) {
                return snap;
              }
              await new Promise((r) => setTimeout(r, 80));
            }
            return inspect(['com.pulsehub.pulse-radar', 'com.pulsehub.focus-clock']);
          })()`,
        );

        expect(restoredCards['com.pulsehub.pulse-radar']?.frozen).toBe('false');
        expect(restoredCards['com.pulsehub.pulse-radar']?.pill).toBe('0 FPS');
        expect(restoredCards['com.pulsehub.pulse-radar']?.distinct).toBeGreaterThan(200);
        expect(restoredCards['com.pulsehub.focus-clock']?.frozen).toBe('false');
        expect(restoredCards['com.pulsehub.focus-clock']?.pill).toBe('0 FPS');
        expect(restoredCards['com.pulsehub.focus-clock']?.distinct).toBeGreaterThan(200);

        // --- Part B: > 5 Concurrent Workers LRU Eviction + Stay Frozen + Click to Thaw ---
        const loadLruDone = new Promise<void>((resolve) => cdp!.on('Page.loadEventFired', () => resolve()));
        await cdp.send('Page.navigate', { url: `${baseUrl}/__issue47_lru.html` });
        await Promise.race([loadLruDone, new Promise((r) => setTimeout(r, 8000))]);

        const lruInspectScript = `() => {
          return Array.from(document.querySelectorAll('[data-harness-id]')).map((host) => {
            const id = host.getAttribute('data-harness-id');
            const wrap = host.querySelector('.canvas-card-wrap');
            const pill = host.querySelector('.canvas-fps-pill');
            const canvas = host.querySelector('canvas');
            let distinct = 0;
            if (canvas) {
              const probe = document.createElement('canvas');
              probe.width = 160;
              probe.height = 90;
              const ctx = probe.getContext('2d');
              ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
              const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
              const r0 = data[0], g0 = data[1], b0 = data[2];
              for (let i = 0; i < data.length; i += 4) {
                if (Math.abs(data[i] - r0) > 6 || Math.abs(data[i + 1] - g0) > 6 || Math.abs(data[i + 2] - b0) > 6) {
                  distinct++;
                }
              }
            }
            return {
              id,
              frozen: wrap?.getAttribute('data-worker-frozen'),
              pill: pill?.textContent?.trim() ?? '',
              distinct,
            };
          });
        }`;

        const afterLru = await evalInPage<
          Array<{ id: string; frozen: string; pill: string; distinct: number }>
        >(
          cdp,
          `(async () => {
            const readAll = ${lruInspectScript};
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
              const rows = readAll();
              if (
                rows.length === 6 &&
                rows[0].frozen === 'true' &&
                rows[0].distinct > 100 &&
                rows.slice(1).every((r) => r.frozen === 'false' && r.distinct > 100)
              ) {
                // Wait 250ms to verify LRU-frozen card does NOT thrash back to active
                await new Promise((r) => setTimeout(r, 250));
                return readAll();
              }
              await new Promise((r) => setTimeout(r, 60));
            }
            return readAll();
          })()`,
        );

        expect(errors).toEqual([]);
        expect(afterLru).toHaveLength(6);
        expect(afterLru[0].frozen).toBe('true');
        expect(afterLru[0].pill).toBe('FROZEN · 0 FPS');
        expect(afterLru[0].distinct).toBeGreaterThan(100);
        for (const activeCard of afterLru.slice(1)) {
          expect(activeCard.frozen).toBe('false');
          expect(activeCard.distinct).toBeGreaterThan(100);
        }

        // Click frozen lru-card-1 -> must thaw immediately, render non-blank, and LRU-evict lru-card-2
        const afterClickThaw = await evalInPage<
          Array<{ id: string; frozen: string; pill: string; distinct: number }>
        >(
          cdp,
          `(async () => {
            const target = document.querySelector('[data-harness-id="lru-card-1"] .canvas-card-wrap');
            target.click();
            const readAll = ${lruInspectScript};
            const deadline = Date.now() + 4000;
            while (Date.now() < deadline) {
              const rows = readAll();
              if (
                rows[0].frozen === 'false' &&
                rows[0].distinct > 100 &&
                rows[1].frozen === 'true' &&
                rows[1].distinct > 100
              ) {
                return rows;
              }
              await new Promise((r) => setTimeout(r, 60));
            }
            return readAll();
          })()`,
        );

        expect(afterClickThaw[0].frozen).toBe('false');
        expect(afterClickThaw[0].distinct).toBeGreaterThan(100);
        expect(afterClickThaw[1].frozen).toBe('true');
        expect(afterClickThaw[1].pill).toBe('FROZEN · 0 FPS');
        expect(afterClickThaw[1].distinct).toBeGreaterThan(100);

        expect(errors).toEqual([]);
      } finally {
        cdp?.close();
        chromeProc?.kill('SIGTERM');
        await viteServer.close();
        await new Promise((r) => setTimeout(r, 150));
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
    45000,
  );
});
