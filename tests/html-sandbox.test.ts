import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  executePreviewAction,
  validateBusPublishTopic,
} from '../src/canvas-runtime/browserPreview';
import { HtmlSandboxPool, MAX_ACTIVE_HTML_SANDBOXES } from '../src/canvas-runtime/HtmlSandboxPool';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
  HTML_SANDBOX_CSP,
  parseSandboxInboundMessage,
  resolvePackageHtml,
  sanitizeSandboxStatePatch,
  scanHtmlSandboxStatic,
} from '../src/canvas-runtime/HtmlSandboxProtocol';
import {
  verifyWidgetInSandbox,
  type SandboxRuntimeAdapter,
} from '../src/canvas-runtime/SandboxVerifier';
import { HtmlSandboxCard } from '../src/components/HtmlSandboxCard';
import type { SandboxVerifyRequest } from '../src/generated/protocol';
import {
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  normalizeMaxActiveHtmlSandboxes,
} from '../src/theme/desktopConfig';
import { getThemeCssVariables, THEMES } from '../src/theme/tokens';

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

describe('L1/L2: html-sandbox Contract, Strict CSP, Pool & Bridge Protocol', () => {
  it('locks iframe sandbox attribute to allow-scripts only and enforces connect-src none CSP', () => {
    expect(HTML_SANDBOX_ATTRIBUTE).toBe('allow-scripts');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-same-origin');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-top-navigation');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-popups');

    expect(HTML_SANDBOX_CSP).toContain("default-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("connect-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("object-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("frame-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("worker-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("form-action 'none'");
    expect(HTML_SANDBOX_CSP).toContain("base-uri 'none'");
  });

  it('injects strict CSP meta first in <head>, neutralizes untrusted meta/base, and escapes state JSON', () => {
    const adversarialHtml = [
      '<script>fetch("https://evil.com/early")</script>',
      '<base href="https://evil.com/">',
      '<meta http-equiv="Content-Security-Policy" content="connect-src *">',
      '<meta http-equiv="refresh" content="0;url=https://evil.com">',
      '<head><style>.box{color:var(--ph-accent)}</style></head>',
      '<body><div id="root">hi</div></body>',
    ].join('\n');

    const doc = buildHtmlSandboxSrcdoc(adversarialHtml, {
      widgetId: 'com.pulsehub.evil',
      state: { note: '</script><script>evil()</script>' },
      tokens: THEMES.obsidian,
      size: { width: 360, height: 240 },
      hidden: false,
      actions: [],
    });

    const cspIdx = doc.indexOf('<meta http-equiv="Content-Security-Policy"');
    const firstUserScriptIdx = doc.indexOf('evil.com/early');
    expect(cspIdx).toBeGreaterThan(-1);
    expect(firstUserScriptIdx).toBeGreaterThan(cspIdx);
    expect(doc).not.toContain('connect-src *');
    expect(doc).not.toContain('<base ');
    expect(doc).not.toContain('http-equiv="refresh"');
    expect(doc).toContain('\\u003c/script\\u003e\\u003cscript\\u003eevil()\\u003c/script\\u003e');
    expect(doc).toContain('--ph-accent: #7c8cf8;');
  });

  it('static scan blocks forbidden storage, network, and Tauri APIs while allowing postMessage', () => {
    expect(scanHtmlSandboxStatic('').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>window.__TAURI__.invoke("x")</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>localStorage.getItem("k")</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>new XMLHttpRequest()</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>eval("1+1")</script>').ok).toBe(false);

    const safe =
      '<div>Ready</div><script>window.parent.postMessage({type:"ph:action",actionId:"sync"}, "*");</script>';
    expect(scanHtmlSandboxStatic(safe)).toEqual({ ok: true });
  });

  it('strictly allowlists inbound postMessage frames and strips prototype pollution keys', () => {
    expect(parseSandboxInboundMessage({ type: 'ph:ready' })).toEqual({ type: 'ph:ready' });
    expect(parseSandboxInboundMessage({ type: 'ph:action', actionId: 'sync' })).toEqual({
      type: 'ph:action',
      actionId: 'sync',
    });
    expect(
      parseSandboxInboundMessage({
        type: 'ph:action',
        actionId: 'move_task',
        payload: JSON.parse('{"taskId":"kb-1","__proto__":{"evil":true},"to":"doing"}'),
      }),
    ).toEqual({
      type: 'ph:action',
      actionId: 'move_task',
      payload: { taskId: 'kb-1', to: 'doing' },
    });
    expect(parseSandboxInboundMessage({ type: 'ph:action', actionId: '   ' })).toBeNull();
    expect(parseSandboxInboundMessage({ type: 'arbitrary:exec', code: 'rm -rf' })).toBeNull();
    expect(parseSandboxInboundMessage({ type: 'ph:state-update', state: ['not-obj'] })).toBeNull();

    const pollutedPayload = JSON.parse(
      '{"ok":true,"__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"day":6}}',
    ) as Record<string, unknown>;
    const sanitized = sanitizeSandboxStatePatch(pollutedPayload);
    expect(sanitized).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(sanitized!, '__proto__')).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(
        sanitized!.nested as Record<string, unknown>,
        'constructor',
      ),
    ).toBe(false);
    expect((sanitized!.nested as Record<string, unknown>).day).toBe(6);

    const oversized = { blob: 'x'.repeat(300 * 1024) };
    expect(sanitizeSandboxStatePatch(oversized)).toBeNull();
  });

  it('enforces HtmlSandboxPool LRU eviction and dynamic maxActive reconfiguration from settings', () => {
    expect(MAX_ACTIVE_HTML_SANDBOXES).toBe(DEFAULT_MAX_ACTIVE_HTML_SANDBOXES);
    expect(DEFAULT_DESKTOP_SETTINGS.maxActiveHtmlSandboxes).toBe(4);
    expect(normalizeMaxActiveHtmlSandboxes(0)).toBe(1);
    expect(normalizeMaxActiveHtmlSandboxes(99)).toBe(12);

    const pool = new HtmlSandboxPool(3);
    const frozen: string[] = [];
    const evicted: string[] = [];

    for (const id of ['h-1', 'h-2', 'h-3']) {
      expect(
        pool.register(
          id,
          { requestFreeze: () => frozen.push(id), terminate: vi.fn() },
          () => evicted.push(id),
        ),
      ).toEqual([]);
    }
    expect(pool.activeCount()).toBe(3);

    // Touch h-1 -> h-2 is LRU
    pool.touch('h-1');
    expect(pool.register('h-4', { terminate: vi.fn() }, vi.fn())).toEqual(['h-2']);
    expect(frozen).toEqual(['h-2']);
    expect(evicted).toEqual(['h-2']);

    // Lowering cap dynamically from 3 to 1 evicts the 2 oldest (h-3, h-1) leaving h-4
    const shrunk = pool.setMaxActive(1);
    expect(shrunk).toEqual(['h-3', 'h-1']);
    expect(pool.getActiveIds()).toEqual(['h-4']);
  });

  it('renders HtmlSandboxCard iframe strictly with sandbox="allow-scripts" and no unsafe flags', () => {
    const markup = renderToStaticMarkup(
      React.createElement(HtmlSandboxCard, {
        widgetId: 'com.pulsehub.sprint-planner',
        title: 'Sprint 日程微应用',
        html: '<div>Hello Sandbox</div>',
        width: 360,
        height: 260,
        state: {},
        tokens: THEMES.obsidian,
        actions: [],
        windowHidden: false,
        lowPower: false,
        lastActionOutcome: null,
        onStateUpdate: vi.fn(),
        onTriggerActionById: vi.fn().mockReturnValue({ ok: true }),
      }),
    );
    expect(markup).toContain('<iframe');
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).toContain('referrerPolicy="no-referrer"');
    expect(markup).not.toContain('allow-same-origin');
    expect(markup).not.toContain('allow-top-navigation');
    expect(markup).not.toContain('allow-popups');
  });

  it('verifies html-sandbox packages via SandboxVerifier (viewHtml + viewJs fallback + error capture)', async () => {
    const adapter: SandboxRuntimeAdapter = {
      runLogic: async () => ({ ok: true, nextState: { ready: true }, durationMs: 0.4 }),
      runViewFrame: async () => ({ ok: true, frameDurationMs: 0.5, needsNextFrame: false }),
      runHtmlTrial: async (html) => {
        if (html.includes('throwBoom')) {
          return { ok: false, frameDurationMs: 2.1, error: 'ReferenceError: throwBoom is not defined' };
        }
        return { ok: true, frameDurationMs: 3.2, needsNextFrame: false };
      },
    };

    const makeReq = (viewHtml: string | null, viewJs = ''): SandboxVerifyRequest => ({
      requestId: 'html-verify-1',
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.html-test',
          name: 'HTML Test',
          version: '0.1.0',
          author: 'test',
          renderer: 'html-sandbox',
          defaultSize: { w: 360, h: 260 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
        },
        logicJs: null,
        viewJs,
        viewHtml,
      },
      sampleEvent: { topic: 'system.pulse', payload: {}, ts: 1765000000000, source: 'test' },
    });

    const okRes = await verifyWidgetInSandbox(makeReq('<div>OK</div>'), THEMES.obsidian, adapter);
    expect(okRes.passed).toBe(true);
    expect(okRes.sandboxExecuted).toBe(true);
    expect(okRes.withinFrameBudget).toBe(true);

    // viewJs fallback HTML
    expect(resolvePackageHtml({ viewHtml: null, viewJs: '<div>Fallback</div>' })).toBe(
      '<div>Fallback</div>',
    );
    const fallbackRes = await verifyWidgetInSandbox(
      makeReq(null, '<div>Fallback</div>'),
      THEMES.obsidian,
      adapter,
    );
    expect(fallbackRes.passed).toBe(true);

    // Static violation rejected before execution
    const staticErr = await verifyWidgetInSandbox(
      makeReq('<script>localStorage.clear()</script>'),
      THEMES.obsidian,
      adapter,
    );
    expect(staticErr.passed).toBe(false);
    expect(staticErr.staticPassed).toBe(false);
    expect(staticErr.runtimeError).toContain('localStorage');

    // Runtime error reported from HTML trial
    const rtErr = await verifyWidgetInSandbox(
      makeReq('<script>throwBoom()</script>'),
      THEMES.obsidian,
      adapter,
    );
    expect(rtErr.passed).toBe(false);
    expect(rtErr.sandboxExecuted).toBe(true);
    expect(rtErr.runtimeError).toContain('[view.html]');
    expect(rtErr.runtimeError).toContain('throwBoom');
  });

  it('validates bus_publish showcase actions and enforces zero-CDN / static sandbox rules on scratchpad & kanban', async () => {
    expect(validateBusPublishTopic('notes.updated')).toEqual({ ok: true, topic: 'notes.updated' });
    expect(validateBusPublishTopic('hub.widget.updated').ok).toBe(false);
    expect(validateBusPublishTopic('').ok).toBe(false);

    for (const widgetId of ['com.pulsehub.quick-scratchpad', 'com.pulsehub.mini-kanban']) {
      const manifestRaw = fs.readFileSync(
        path.join(process.cwd(), 'widgets', widgetId, 'manifest.json'),
        'utf8',
      );
      const html = fs.readFileSync(
        path.join(process.cwd(), 'widgets', widgetId, 'view.html'),
        'utf8',
      );
      const manifest = JSON.parse(manifestRaw) as SandboxVerifyRequest['package']['manifest'];

      expect(scanHtmlSandboxStatic(html)).toEqual({ ok: true });
      expect(html).not.toMatch(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i);
      expect(manifest.permissions.network).toEqual([]);
      expect(manifest.permissions.commands ?? []).toEqual([]);

      const firstAction = manifest.actions[0];
      const res = await executePreviewAction(
        {
          package: { manifest, logicJs: null, viewJs: '', viewHtml: html },
        },
        firstAction.id,
        false,
        { snippet: 'Hello bus', taskId: 'kb-2' },
      );
      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect((res.response as { topic: string }).topic).toBe(firstAction.topic);
    }
  });
});

describe('L2: Real Browser <iframe sandbox="allow-scripts"> Isolation & Bridge Regression', () => {
  const chromeBin = findChromeExecutable();
  const maybeIt = chromeBin ? it : it.skip;

  maybeIt(
    'blocks window.parent, localStorage, __TAURI__, and fetch inside iframe while syncing --ph-* tokens, visibility, and actions',
    async () => {
      const targetUrlServer = http.createServer((req, res) => {
        if (req.url === '/probe') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"leaked":true}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><div id="host"></div></body></html>');
      });

      await new Promise<void>((resolve) => targetUrlServer.listen(0, '127.0.0.1', resolve));
      const hostPort = (targetUrlServer.address() as net.AddressInfo).port;

      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-l2-html-'));
      const cdpPort = await getFreePort();
      let chromeProc: ChildProcess | null = null;
      let cdp: MiniCdpClient | null = null;

      try {
        chromeProc = spawn(
          chromeBin!,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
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

        const loadDone = new Promise<void>((resolve) => cdp!.on('Page.loadEventFired', () => resolve()));
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${hostPort}/` });
        await Promise.race([loadDone, new Promise((r) => setTimeout(r, 5000))]);

        const testHtml = `
          <style>
            @keyframes pulse { from { opacity: 0.4; } to { opacity: 1; } }
            #animDot { animation: pulse 1s infinite; color: var(--ph-accent); }
          </style>
          <div id="animDot">Probe</div>
          <button id="actBtn" type="button">Trigger</button>
          <script>
            const probe = {
              parentBlocked: false,
              localStorageBlocked: false,
              tauriUndefined: false,
              parentTauriBlocked: false,
              fetchBlocked: false,
              initialAccent: getComputedStyle(document.documentElement).getPropertyValue('--ph-accent').trim(),
              themeAfterUpdate: '',
              accentAfterUpdate: '',
              visibilitySeen: '',
              animPlayStateWhenHidden: '',
              actionResultOk: false
            };

            try {
              const _d = window.parent.document;
              probe.parentBlocked = !_d;
            } catch (err) {
              probe.parentBlocked = err && err.name === 'SecurityError';
            }

            try {
              window.localStorage.setItem('x', '1');
            } catch (err) {
              probe.localStorageBlocked = err && err.name === 'SecurityError';
            }

            probe.tauriUndefined = typeof window.__TAURI__ === 'undefined' && typeof window.__TAURI_INTERNALS__ === 'undefined';
            try {
              probe.parentTauriBlocked = typeof window.parent.__TAURI__ === 'undefined';
            } catch (err) {
              probe.parentTauriBlocked = err && err.name === 'SecurityError';
            }

            document.getElementById('actBtn').addEventListener('click', () => {
              window.pulseHub.triggerAction('sync-bus-health');
            });

            window.pulseHub.onTokens((tok) => {
              probe.themeAfterUpdate = tok.id;
              probe.accentAfterUpdate = getComputedStyle(document.documentElement).getPropertyValue('--ph-accent').trim();
            });

            window.pulseHub.onVisibility((info) => {
              probe.visibilitySeen = info.visibility;
              probe.animPlayStateWhenHidden = getComputedStyle(document.getElementById('animDot')).animationPlayState;
            });

            window.pulseHub.onActionResult((res) => {
              probe.actionResultOk = Boolean(res && res.ok && res.actionId === 'sync-bus-health');
              window.parent.postMessage({ type: 'test:probe-done', probe }, '*');
            });

            fetch('http://127.0.0.1:${hostPort}/probe')
              .then(() => {
                probe.fetchBlocked = false;
                window.parent.postMessage({ type: 'test:security-probe', probe }, '*');
              })
              .catch(() => {
                probe.fetchBlocked = true;
                window.parent.postMessage({ type: 'test:security-probe', probe }, '*');
              });
          </script>
        `;

        const srcdoc = buildHtmlSandboxSrcdoc(testHtml, {
          widgetId: 'com.pulsehub.l2-probe',
          state: { ok: true },
          tokens: THEMES.obsidian,
          size: { width: 320, height: 200 },
          hidden: false,
          actions: [
            {
              id: 'sync-bus-health',
              label: 'Sync',
              type: 'http_webhook',
              url: `http://127.0.0.1:${hostPort}/probe`,
              method: 'GET',
              requiresConfirm: true,
            },
          ],
        });

        const paperVars = getThemeCssVariables(THEMES.paper);
        const evalRes = (await cdp.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `new Promise((resolve, reject) => {
            window.__TAURI__ = { secretToken: 'host-tauri-secret' };
            window.localStorage.setItem('host-secret', 'must-not-leak');

            const results = {
              receivedActions: [],
              securityProbe: null,
              finalProbe: null,
            };

            const iframe = document.createElement('iframe');
            iframe.setAttribute('sandbox', ${JSON.stringify(HTML_SANDBOX_ATTRIBUTE)});
            iframe.setAttribute('referrerpolicy', 'no-referrer');

            const timer = setTimeout(() => reject(new Error('L2 iframe probe timeout: ' + JSON.stringify(results))), 8000);

            window.addEventListener('message', (ev) => {
              if (ev.source !== iframe.contentWindow) return;
              const d = ev.data || {};
              if (d.type === 'test:security-probe') {
                results.securityProbe = d.probe;
                // 1. Live theme switch obsidian -> paper
                iframe.contentWindow.postMessage({
                  type: 'ph:tokens',
                  tokens: ${JSON.stringify(THEMES.paper)},
                  cssVars: ${JSON.stringify(paperVars)},
                }, '*');
                // 2. Visibility hidden notification
                iframe.contentWindow.postMessage({
                  type: 'ph:visibility',
                  hidden: true,
                  visibility: 'hidden',
                }, '*');
                // 3. Trigger action button inside sandbox
                iframe.contentWindow.postMessage({
                  type: 'ph:state',
                  state: { triggerNow: true },
                }, '*');
                setTimeout(() => {
                  // Click button inside sandbox via synthetic trigger or dispatch inside? Wait: parent CANNOT access iframe.contentDocument!
                  // Let's verify parent cannot touch iframe.contentDocument, and test ph:action via sandbox click or message!
                }, 20);
              }
              if (d.type === 'ph:action') {
                results.receivedActions.push(d.actionId);
                iframe.contentWindow.postMessage({
                  type: 'ph:action-result',
                  actionId: d.actionId,
                  ok: true,
                  status: 200,
                }, '*');
              }
              if (d.type === 'test:probe-done') {
                results.finalProbe = d.probe;
                results.parentCannotTouchChildDom = (() => {
                  try { return !iframe.contentDocument; } catch { return true; }
                })();
                clearTimeout(timer);
                resolve(results);
              }
            });

            iframe.srcdoc = ${JSON.stringify(srcdoc.replace(
              "document.getElementById('actBtn').addEventListener('click', () => {\n              window.pulseHub.triggerAction('sync-bus-health');\n            });",
              "window.pulseHub.onState((s) => { if (s && s.triggerNow) document.getElementById('actBtn').click(); });\n            document.getElementById('actBtn').addEventListener('click', () => {\n              window.pulseHub.triggerAction('sync-bus-health');\n            });",
            ))};
            document.getElementById('host').appendChild(iframe);
          })`,
        })) as { result?: { value?: Record<string, unknown> }; exceptionDetails?: { text?: string } };

        expect(evalRes.exceptionDetails).toBeUndefined();
        const val = evalRes.result?.value as {
          receivedActions: string[];
          parentCannotTouchChildDom: boolean;
          securityProbe: {
            parentBlocked: boolean;
            localStorageBlocked: boolean;
            tauriUndefined: boolean;
            parentTauriBlocked: boolean;
            fetchBlocked: boolean;
            initialAccent: string;
          };
          finalProbe: {
            themeAfterUpdate: string;
            accentAfterUpdate: string;
            visibilitySeen: string;
            animPlayStateWhenHidden: string;
            actionResultOk: boolean;
          };
        };

        expect(val.parentCannotTouchChildDom).toBe(true);
        expect(val.securityProbe.parentBlocked).toBe(true);
        expect(val.securityProbe.localStorageBlocked).toBe(true);
        expect(val.securityProbe.tauriUndefined).toBe(true);
        expect(val.securityProbe.parentTauriBlocked).toBe(true);
        expect(val.securityProbe.fetchBlocked).toBe(true);
        expect(val.securityProbe.initialAccent).toBe(THEMES.obsidian.colors.accent);

        expect(val.finalProbe.themeAfterUpdate).toBe('paper');
        expect(val.finalProbe.accentAfterUpdate).toBe(THEMES.paper.colors.accent);
        expect(val.finalProbe.visibilitySeen).toBe('hidden');
        expect(val.finalProbe.animPlayStateWhenHidden).toBe('paused');
        expect(val.receivedActions).toEqual(['sync-bus-health']);
        expect(val.finalProbe.actionResultOk).toBe(true);
      } finally {
        cdp?.close();
        chromeProc?.kill('SIGTERM');
        targetUrlServer.close();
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
