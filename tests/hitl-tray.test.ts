import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { HitlTray } from '../src/components/HitlTray';
import {
  applyPreviewAskSubmission,
  applyPreviewDismissPresent,
  buildAskSubmissionPayload,
  buildInitialFormDraft,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
  getSourceAgentMeta,
  resolveEffectiveAskOptions,
  validateAndNormalizeFormDraft,
} from '../src/components/hitlHelpers';
import type { HitlAskCard, HitlInboxSnapshot, HitlPresentCard } from '../src/generated/protocol';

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
    const pwCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(
            pwCache,
            dir,
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
          path.join(pwCache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        );
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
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

class TestCdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();
  private listeners = new Map<string, Array<(params: unknown) => void>>();

  constructor(private readonly wsUrl: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('CDP websocket error')));
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) {
            fn(msg.params);
          }
        }
      });
    });
  }

  on(method: string, fn: (params: unknown) => void): void {
    const list = this.listeners.get(method) ?? [];
    list.push(fn);
    this.listeners.set(method, list);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function buildSampleSnapshot(): HitlInboxSnapshot {
  const now = 1765000000000;
  const choiceAsk: HitlAskCard = {
    requestId: 'ask-choice-1',
    title: 'Confirm production replica failover',
    sourceAgent: 'claude-code',
    urgency: 'attention',
    timeoutSec: 300,
    body: {
      subtitle: 'us-west-2 primary maintenance window',
      blocks: [
        {
          type: 'row',
          children: [
            { type: 'kpi', label: 'Replication Lag', value: 12, unit: 'ms', tone: 'success' },
            { type: 'kpi', label: 'Active Queries', value: 48, tone: 'accent' },
          ],
        },
        {
          type: 'markdown',
          content: 'Promote **replica-02** to primary before draining `db-primary-01`.',
        },
      ],
    },
    response: {
      kind: 'choice',
      options: [
        { id: 'approve', label: 'Approve', tone: 'primary' },
        { id: 'dry_run', label: 'Dry Run First', tone: 'default' },
        { id: 'reject', label: 'Cancel', tone: 'danger' },
      ],
      fields: [],
      allowComment: true,
    },
    createdAt: now,
    expiresAt: now + 300_000,
  };

  const formAsk: HitlAskCard = {
    requestId: 'ask-form-2',
    title: 'Canary rollout parameters',
    sourceAgent: 'codex',
    urgency: 'normal',
    timeoutSec: 180,
    body: {
      blocks: [
        {
          type: 'table',
          columns: [
            { key: 'svc', label: 'Service' },
            { key: 'ver', label: 'Target', align: 'right' },
          ],
          rows: [{ svc: 'api-gateway', ver: 'v2.14.0' }],
          compact: true,
        },
      ],
    },
    response: {
      kind: 'form',
      options: [],
      fields: [
        {
          id: 'env',
          label: 'Target Environment',
          type: 'select',
          required: true,
          options: [
            { value: 'staging', label: 'Staging' },
            { value: 'prod', label: 'Production' },
          ],
          defaultValue: 'staging',
        },
        {
          id: 'trafficPct',
          label: 'Canary Traffic %',
          type: 'number',
          required: true,
          min: 5,
          max: 100,
          defaultValue: 20,
        },
        {
          id: 'notifySlack',
          label: 'Notify #ops-releases',
          type: 'boolean',
          defaultValue: true,
        },
        {
          id: 'tag',
          label: 'Release Tag',
          type: 'text',
          required: true,
          placeholder: 'e.g. v2.14.0-rc1',
          defaultValue: 'v2.14.0-rc1',
        },
      ],
      allowComment: true,
      submitLabel: 'Start Rollout',
    },
    createdAt: now + 1000,
    expiresAt: now + 181_000,
  };

  const runningPresent: HitlPresentCard = {
    cardId: 'opencode-build-1',
    title: 'Workspace Test Suite',
    sourceAgent: 'opencode',
    status: 'running',
    urgency: 'normal',
    dismissible: true,
    body: {
      blocks: [
        {
          type: 'progress',
          label: 'Integration Checks',
          value: 72,
          max: 100,
          detail: '18 / 25 suites',
        },
        {
          type: 'log',
          entries: [{ time: '19:20:01', level: 'info', message: 'cargo test -p core-protocol passed' }],
        },
      ],
    },
    createdAt: now,
    updatedAt: now + 2000,
  };

  return {
    pendingAsks: [choiceAsk, formAsk],
    ephemeralCards: [runningPresent],
    pendingAskCount: 2,
    totalCount: 3,
    hasAttention: true,
  };
}

describe('L1: HITL Helpers, Validation & Multi-Agent State Transitions', () => {
  it('maps external agent identifiers and defaults confirm options cleanly', () => {
    expect(getSourceAgentMeta('claude-code')).toEqual({ label: 'Claude Code', key: 'claude' });
    expect(getSourceAgentMeta('codex')).toEqual({ label: 'Codex', key: 'codex' });
    expect(getSourceAgentMeta('agy')).toEqual({ label: 'AGY', key: 'agy' });
    expect(getSourceAgentMeta('opencode')).toEqual({ label: 'OpenCode', key: 'opencode' });
    expect(getSourceAgentMeta('custom-bot')).toEqual({ label: 'custom-bot', key: 'default' });

    const confirmOpts = resolveEffectiveAskOptions({
      kind: 'confirm',
      options: [],
      fields: [],
      allowComment: false,
    });
    expect(confirmOpts.map((o) => [o.id, o.tone])).toEqual([
      ['confirm', 'primary'],
      ['cancel', 'danger'],
    ]);
  });

  it('validates and normalizes form fields across text, select, boolean, and number', () => {
    const snap = buildSampleSnapshot();
    const formCard = snap.pendingAsks[1];
    const draft = buildInitialFormDraft(formCard.response.fields);
    expect(draft).toEqual({
      env: 'staging',
      trafficPct: 20,
      notifySlack: true,
      tag: 'v2.14.0-rc1',
    });

    const invalid = validateAndNormalizeFormDraft(formCard.response.fields, {
      ...draft,
      trafficPct: '2',
      tag: '   ',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.trafficPct).toContain('5');
      expect(invalid.errors.tag).toBeDefined();
    }

    const valid = validateAndNormalizeFormDraft(formCard.response.fields, {
      env: 'prod',
      trafficPct: '35',
      notifySlack: false,
      tag: 'rel-58',
    });
    expect(valid).toEqual({
      ok: true,
      values: {
        env: 'prod',
        trafficPct: 35,
        notifySlack: false,
        tag: 'rel-58',
      },
    });
  });

  it('detects only newly introduced attention cards and updates preview counts cleanly', () => {
    const snap = buildSampleSnapshot();
    expect(detectNewAttentionCard(EMPTY_HITL_SNAPSHOT, snap)).toBe(true);
    expect(detectNewAttentionCard(snap, snap)).toBe(false);

    const afterChoice = applyPreviewAskSubmission(
      snap,
      buildAskSubmissionPayload('ask-choice-1', 'answered', {
        choice: 'approve',
        comment: 'ship it',
      }),
    );
    expect(afterChoice.pendingAskCount).toBe(1);
    expect(afterChoice.hasAttention).toBe(false);
    expect(afterChoice.totalCount).toBe(2);

    const afterDismissPresent = applyPreviewDismissPresent(afterChoice, 'opencode-build-1');
    expect(afterDismissPresent.ephemeralCards).toHaveLength(0);
    expect(afterDismissPresent.totalCount).toBe(1);
  });
});

describe('L1/L2: HitlTray Rendering, SchemaCard Reuse & XSS Blocking', () => {
  it('renders multi-agent queue, choice/form controls, and Rich Blocks inside HitlTray', () => {
    const snap = buildSampleSnapshot();
    const html = renderToStaticMarkup(
      React.createElement(HitlTray, {
        open: true,
        snapshot: snap,
        busyId: null,
        onSubmitAsk: () => {},
        onDismissPresent: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain('交互收件箱');
    expect(html).toContain('待处理 2 · 临时卡片 1');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Codex');
    expect(html).toContain('OpenCode');
    expect(html).toContain('schema-kpi-value');
    expect(html).toContain('schema-table');
    expect(html).toContain('schema-progress-track');
    expect(html).toContain('schema-log-stream');
    expect(html).toContain('Approve');
    expect(html).toContain('Dry Run First');
    expect(html).toContain('Start Rollout');
  });

  it('does not render Push/Pull waiting placeholder for plain confirm prompts and blocks XSS in Rich Blocks', () => {
    const unsafeAsk: HitlAskCard = {
      requestId: 'ask-xss',
      title: 'Verify plain confirm + XSS sanitization',
      sourceAgent: 'agy',
      urgency: 'normal',
      timeoutSec: 60,
      body: {
        overrideBg: 'red; background-image: url(https://evil.example)',
        blocks: [
          {
            type: 'markdown',
            content: '<script>alert(1)</script> [click](javascript:alert(2))',
          },
          {
            type: 'image',
            src: 'data:image/svg+xml,<svg onload=alert(3)>',
          },
        ],
      },
      response: {
        kind: 'confirm',
        options: [],
        fields: [],
        allowComment: false,
      },
      createdAt: 1000,
      expiresAt: 61000,
    };
    const plainAsk: HitlAskCard = {
      ...unsafeAsk,
      requestId: 'ask-plain',
      body: { subtitle: 'Simple confirmation without blocks' },
    };

    const html = renderToStaticMarkup(
      React.createElement(HitlTray, {
        open: true,
        snapshot: {
          pendingAsks: [unsafeAsk, plainAsk],
          ephemeralCards: [],
          pendingAskCount: 2,
          totalCount: 2,
          hasAttention: false,
        },
        busyId: null,
        onSubmitAsk: () => {},
        onDismissPresent: () => {},
        onClose: () => {},
      }),
    );

    expect(html).not.toContain('Waiting for Push / Pull events…');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:alert');
    expect(html).not.toContain('https://evil.example');
    expect(html).toContain('已拦截图片');
    expect(html).toContain('Simple confirmation without blocks');
  });
});

describe('L3: Browser E2E Interactive Flow (confirm / choice / form + ui.present)', () => {
  it('auto-reveals on urgency=attention and completes choice, form, and present dismissal with 0 errors', async () => {
    const chromeBin = findChromeExecutable();
    if (!chromeBin) {
      return;
    }

    const vitePort = await getFreePort();
    const cdpPort = await getFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-hitl-e2e-'));

    const server = await createServer({
      root: process.cwd(),
      cacheDir: path.join(userDataDir, 'vite-cache'),
      server: { host: '127.0.0.1', port: vitePort, strictPort: true },
      logLevel: 'silent',
    });
    await server.listen();

    let chromeProc: ChildProcess | null = null;
    let cdp: TestCdpClient | null = null;

    try {
      chromeProc = spawn(
        chromeBin,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${userDataDir}`,
          '--window-size=1280,820',
          'about:blank',
        ],
        { stdio: 'ignore' },
      );

      const targets = await waitForJson<Array<{ type: string; webSocketDebuggerUrl?: string }>>(
        `http://127.0.0.1:${cdpPort}/json/list`,
      );
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (!pageTarget?.webSocketDebuggerUrl) {
        throw new Error('Failed to acquire headless Chrome page target');
      }

      cdp = new TestCdpClient(pageTarget.webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      const errors: string[] = [];
      cdp.on('Runtime.exceptionThrown', (params) => {
        const p = params as { exceptionDetails?: { text?: string } };
        errors.push(`pageerror: ${p.exceptionDetails?.text ?? 'unknown'}`);
      });
      cdp.on('Runtime.consoleAPICalled', (params) => {
        const p = params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
        if (p.type === 'error') {
          errors.push(`console.error: ${(p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')}`);
        }
      });

      const loadDone = new Promise<void>((resolve) => {
        cdp?.on('Page.loadEventFired', () => resolve());
      });
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${vitePort}` });
      await Promise.race([loadDone, new Promise((r) => setTimeout(r, 8000))]);
      await new Promise((r) => setTimeout(r, 700));

      const snap = buildSampleSnapshot();

      // Inject live HITL snapshot via browser preview bridge -> urgency: 'attention' must auto-open tray
      const injectRes = await cdp.send<{ result?: { value?: { trayOpen: boolean; badge: string } } }>(
        'Runtime.evaluate',
        {
          expression: `(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-hitl', { detail: ${JSON.stringify(snap)} }));
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({
                  trayOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
                  badge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                });
              }, 120);
            });
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
      );

      expect(injectRes.result?.value).toEqual({ trayOpen: true, badge: '2' });

      // 1. Submit choice card with optional comment
      const choiceRes = await cdp.send<{ result?: { value?: { remainingBadge: string; toast: string } } }>(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const card = document.querySelector('[data-testid="hitl-ask-ask-choice-1"]');
            const commentInput = card.querySelector('.hitl-comment-input');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(commentInput, 'Looks good');
            commentInput.dispatchEvent(new Event('input', { bubbles: true }));
            card.querySelector('[data-hitl-choice="approve"]').click();
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({
                  remainingBadge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                  toast: document.querySelector('.hud-toast')?.textContent ?? '',
                });
              }, 120);
            });
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
      );
      expect(choiceRes.result?.value?.remainingBadge).toBe('1');
      expect(choiceRes.result?.value?.toast).toContain('approve');

      // 2. Submit form card
      const formRes = await cdp.send<{ result?: { value?: { remainingBadge: string; toast: string } } }>(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const formCard = document.querySelector('[data-testid="hitl-ask-ask-form-2"]');
            formCard.querySelector('button[type="submit"]').click();
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({
                  remainingBadge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                  toast: document.querySelector('.hud-toast')?.textContent ?? '',
                });
              }, 120);
            });
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
      );
      // 1 ephemeral ui.present card remains
      expect(formRes.result?.value?.remainingBadge).toBe('1');
      expect(formRes.result?.value?.toast).toContain('表单');

      // 3. Dismiss ephemeral ui.present card
      const presentRes = await cdp.send<{ result?: { value?: { hasBadge: boolean; emptyVisible: boolean } } }>(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const presentCard = document.querySelector('[data-testid="hitl-present-opencode-build-1"]');
            presentCard.querySelector('.hitl-dismiss-btn').click();
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({
                  hasBadge: Boolean(document.querySelector('[data-testid="hud-hitl-count"]')),
                  emptyVisible: Boolean(document.querySelector('.hitl-empty-state')),
                });
              }, 120);
            });
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
      );
      expect(presentRes.result?.value).toEqual({ hasBadge: false, emptyVisible: true });
      expect(errors).toEqual([]);
    } finally {
      cdp?.close();
      if (chromeProc && chromeProc.exitCode === null) {
        chromeProc.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              chromeProc?.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve();
          }, 1500);
          chromeProc?.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore transient Chrome lock files on teardown
      }
    }
  }, 40000);
});
