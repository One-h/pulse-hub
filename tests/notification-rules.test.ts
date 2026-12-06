import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import {
  collectDiscoveredTopics,
  createEmptyPreviewRuleRuntime,
  DEFAULT_NOTIFICATION_SETTINGS,
  evaluatePreviewEventAgainstRules,
  extractPreviewJsonPath,
  filterRulesForTopics,
  isPresetInstalled,
  parseConditionInputValue,
  presetToNotificationRule,
  topicMatchesPattern,
} from '../src/canvas-runtime/notificationRules';
import { HybridCanvas } from '../src/components/HybridCanvas';
import { SettingsModal } from '../src/components/SettingsModal';
import { WidgetConfigModal } from '../src/components/WidgetConfigModal';
import type {
  NotificationHistoryEntry,
  NotificationRule,
  TopicSummary,
  WidgetBundleDto,
} from '../src/generated/protocol';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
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

async function waitForHttp(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class MiniCdp {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(p: unknown) => void>>();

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
          const { resolve: res, reject: rej } = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
          else res(msg.result);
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

describe('L1: Notification Rule Engine Helpers, Presets & UI State Sync', () => {
  it('evaluates nested paths, wildcard topics, sustained forSec, cooldownSec, mute, and presets', () => {
    expect(topicMatchesPattern('alerts.*', 'alerts.webhook')).toBe(true);
    expect(topicMatchesPattern('alerts.*', 'alerts.ci.build')).toBe(true);
    expect(topicMatchesPattern('alerts.*', 'alerts')).toBe(false);
    expect(topicMatchesPattern('*', 'hub.widget.updated')).toBe(false);
    expect(topicMatchesPattern('hub.*', 'hub.widget.updated')).toBe(true);

    const payload = { summary: { totalWaiting: 2 }, engines: [{ name: 'Codex', waiting: 1 }] };
    expect(extractPreviewJsonPath(payload, '$.summary.totalWaiting')).toBe(2);
    expect(extractPreviewJsonPath(payload, 'engines[0].name')).toBe('Codex');
    expect(extractPreviewJsonPath(payload, 'engines.0.waiting')).toBe(1);

    expect(parseConditionInputValue('90', 'gt')).toBe(90);
    expect(parseConditionInputValue('true', 'eq')).toBe(true);
    expect(parseConditionInputValue('error', 'eq')).toBe('error');
    expect(parseConditionInputValue('false', 'exists')).toBe(false);

    const radarPkg = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!.package;
    const preset = radarPkg.manifest.notificationPresets![0];
    const ruleFromPreset = presetToNotificationRule(radarPkg.manifest.id, preset);
    expect(ruleFromPreset.topic).toBe('system.pulse');
    expect(ruleFromPreset.forSec).toBe(60);
    expect(ruleFromPreset.actions.highlightWidgetId).toBe('com.pulsehub.pulse-radar');
    expect(isPresetInstalled([ruleFromPreset], radarPkg.manifest.id, preset)).toBe(true);

    const runtime = createEmptyPreviewRuleRuntime();
    const muted = { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: true };
    const unmuted = { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false };

    // t=0: starts pending window (forSec = 60)
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 95 }, ts: 1000, source: 'test' },
        [ruleFromPreset],
        unmuted,
        runtime,
        1000,
      ).triggers,
    ).toHaveLength(0);

    // t=61s while muted -> suppressed
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 95 }, ts: 61_000, source: 'test' },
        [ruleFromPreset],
        muted,
        runtime,
        61_000,
      ).triggers,
    ).toHaveLength(0);

    // t=62s unmuted -> fires with interpolated template & highlightWidgetId!
    const fired = evaluatePreviewEventAgainstRules(
      { topic: 'system.pulse', payload: { cpuPercent: 96.4 }, ts: 62_000, source: 'test' },
      [ruleFromPreset],
      unmuted,
      runtime,
      62_000,
    ).triggers;
    expect(fired).toHaveLength(1);
    expect(fired[0].title).toContain('96.4');
    expect(fired[0].highlightWidgetId).toBe('com.pulsehub.pulse-radar');

    // t=100s within 300s cooldown -> suppressed
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 99 }, ts: 100_000, source: 'test' },
        [ruleFromPreset],
        unmuted,
        runtime,
        100_000,
      ).triggers,
    ).toHaveLength(0);
  });

  it('collects discovered live topics, filters rules by widget topics, and renders Settings + Config + Card highlight', () => {
    const radarEntry = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const bundles: WidgetBundleDto[] = [
      {
        package: radarEntry.package,
        state: null,
        layout: {
          canvasId: 'default',
          widgetId: radarEntry.id,
          x: 60,
          y: 80,
          w: 340,
          h: 200,
          visible: true,
          zIndex: 1,
        },
      },
    ];
    const liveTopics: TopicSummary[] = [
      { topic: 'system.pulse', sampleCount: 5, lastTs: 5000 },
      { topic: 'hub.widget.updated', sampleCount: 1, lastTs: 4000 },
    ];
    const discovered = collectDiscoveredTopics(liveTopics, bundles);
    expect(discovered.map((t) => t.topic)).toEqual(['system.pulse', 'ci.build']);
    expect(discovered[0].sampleCount).toBe(5);

    const rules: NotificationRule[] = [
      {
        id: 'r-cpu',
        name: 'CPU High',
        enabled: true,
        topic: 'system.pulse',
        matchMode: 'all',
        conditions: [{ path: 'cpuPercent', op: 'gt', value: 85 }],
        forSec: 30,
        cooldownSec: 300,
        actions: {
          osNotification: { enabled: true, title: 'CPU High', body: '{{cpuPercent}}%' },
          highlightWidgetId: radarEntry.id,
          summonEdge: 'right',
        },
        sourceWidgetId: radarEntry.id,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'r-other',
        name: 'Git Dirty',
        enabled: true,
        topic: 'dev.git',
        matchMode: 'all',
        conditions: [],
        forSec: 0,
        cooldownSec: 60,
        actions: {},
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    expect(filterRulesForTopics(rules, ['system.pulse']).map((r) => r.id)).toEqual(['r-cpu']);

    const history: NotificationHistoryEntry[] = [
      {
        id: 'h1',
        ruleId: 'r-cpu',
        ruleName: 'CPU High',
        topic: 'system.pulse',
        title: 'CPU High',
        body: '94%',
        highlightWidgetId: radarEntry.id,
        summonEdge: 'right',
        read: false,
        isTest: false,
        firedAt: 1765000000000,
      },
    ];

    const settingsHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        open: true,
        tab: 'notifications',
        runtime: null,
        activeTheme: THEMES.obsidian,
        desktopSettings: DEFAULT_DESKTOP_SETTINGS,
        hotkeyRegistered: false,
        hotkeyError: null,
        canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
        agents: [],
        agentPref: { selectedId: '', customCommand: '', customArgs: '' },
        installedWidgetIds: new Set([radarEntry.id]),
        galleryBusyId: null,
        bundles,
        notificationRules: rules,
        notificationSettings: DEFAULT_NOTIFICATION_SETTINGS,
        notificationHistory: history,
        busTopics: liveTopics,
        notificationTopicFilter: {
          widgetId: radarEntry.id,
          widgetName: radarEntry.package.manifest.name,
          topics: radarEntry.package.manifest.topics,
        },
        onSelectTab: vi.fn(),
        onSelectTheme: vi.fn(),
        onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
        onSwitchCanvas: vi.fn(),
        onCreateCanvas: vi.fn(),
        onDeleteCanvas: vi.fn(),
        onToggleWindowVisibility: vi.fn(),
        onChangeAgentPref: vi.fn(),
        onDisconnectAgent: vi.fn(),
        onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
        onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
        onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
        onWidgetInstalled: vi.fn(),
        onSimulatePush: vi.fn(),
        onNotify: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(settingsHtml).toContain('data-testid="notifications-settings-tab"');
    expect(settingsHtml).toContain('CPU High');
    expect(settingsHtml).toContain('未读 1');
    expect(settingsHtml).toContain('data-testid="notif-topic-filter-banner"');

    const configHtml = renderToStaticMarkup(
      React.createElement(WidgetConfigModal, {
        bundle: bundles[0],
        currentConfig: {},
        secretKeys: [],
        saving: false,
        notificationRules: rules,
        onCreateSecret: vi.fn(),
        onSave: vi.fn(),
        onOpenNotificationsForWidget: vi.fn(),
        onEnableNotificationPreset: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(configHtml).toContain('配置此卡提醒');
    expect(configHtml).toContain('CPU 持续高负载告警');

    const canvasHtml = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        activeCanvasId: 'default',
        bundles,
        states: {},
        tokens: THEMES.obsidian,
        viewport: { offsetX: 0, offsetY: 0, scale: 1 },
        toolMode: 'select',
        spaceHeld: false,
        effectiveMode: 'select',
        windowHidden: false,
        lowPower: false,
        pulseSignal: null,
        highlightedWidgets: {
          [radarEntry.id]: {
            historyId: 'h1',
            ruleId: 'r-cpu',
            ruleName: 'CPU High',
            title: 'CPU High',
            body: '94%',
            firedAt: 1765000000000,
          },
        },
        runningActionKey: null,
        lastActionOutcome: null,
        onViewportChange: vi.fn(),
        onChangeToolMode: vi.fn(),
        onSpaceHeldChange: vi.fn(),
        onLayoutChange: vi.fn(),
        onOpenConfig: vi.fn(),
        onOpenWidgetNotifications: vi.fn(),
        onDismissWidgetHighlight: vi.fn(),
        onTriggerAction: vi.fn(),
        onTriggerActionById: vi.fn(() => ({ ok: true })),
        onSandboxStateUpdate: vi.fn(),
        onRemixWidget: vi.fn(),
        onRemoveFromCanvas: vi.fn(),
        onExportWidget: vi.fn(),
        onDeleteWidget: vi.fn(),
      }),
    );
    expect(canvasHtml).toContain('widget-frame-alert');
    expect(canvasHtml).toContain('data-alert-highlighted="true"');
    expect(canvasHtml).toContain('🔔 提醒 ×');
  });
});

describe('L2/L3: Real Browser Notification Rule CRUD, Test-Fire, Card Highlight & Shortcut E2E', () => {
  it('supports rule creation, test-fire highlighting, mute toggle, history read/clear, and widget shortcut without console errors', async () => {
    const chromeBin = findChromeExecutable();
    if (!chromeBin) {
      console.warn('Skipping browser notification E2E: Chrome/Chromium executable not found');
      return;
    }

    const appPort = await getFreePort();
    const cdpPort = await getFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-notif-e2e-'));
    const viteCacheDir = path.join(userDataDir, 'vite-cache');

    const server = await createServer({
      root: process.cwd(),
      cacheDir: viteCacheDir,
      server: { host: '127.0.0.1', port: appPort, strictPort: true },
      logLevel: 'silent',
    });
    await server.listen();

    let chromeProc: ChildProcess | null = null;
    let cdp: MiniCdp | null = null;

    try {
      chromeProc = spawn(
        chromeBin,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${userDataDir}`,
          '--window-size=1280,800',
          'about:blank',
        ],
        { stdio: 'ignore' },
      );

      await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
      const targets = (await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) =>
        r.json(),
      )) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (!pageTarget?.webSocketDebuggerUrl) {
        throw new Error('Failed to acquire headless Chrome page target');
      }

      cdp = new MiniCdp(pageTarget.webSocketDebuggerUrl);
      await cdp.connect();

      const errors: string[] = [];
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      cdp.on('Runtime.exceptionThrown', (params) => {
        const p = params as { exceptionDetails?: { text?: string } };
        errors.push(`pageerror: ${p.exceptionDetails?.text ?? 'exception'}`);
      });
      cdp.on('Runtime.consoleAPICalled', (params) => {
        const p = params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
        if (p.type === 'error') {
          errors.push(
            `console.error: ${(p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')}`,
          );
        }
      });

      const evalJson = async <T>(expression: string): Promise<T> => {
        const res = (await cdp!.send('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
        if (res.exceptionDetails) {
          throw new Error(`Eval failed: ${res.exceptionDetails.text}`);
        }
        return res.result?.value as T;
      };

      const loadDone = new Promise<void>((resolve) => cdp!.on('Page.loadEventFired', () => resolve()));
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${appPort}` });
      await Promise.race([loadDone, new Promise((r) => setTimeout(r, 10000))]);
      await new Promise((r) => setTimeout(r, 900));

      // 1. Open widget config modal for CPU Pulse Radar and click "配置此卡提醒"
      await evalJson(`(() => {
        const cfgBtn = document.querySelector('[aria-label="配置 CPU Pulse Radar"]');
        if (!cfgBtn) throw new Error('missing radar config button');
        cfgBtn.click();
      })()`);
      await new Promise((r) => setTimeout(r, 200));

      await evalJson(`(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const jump = btns.find((b) => b.textContent && b.textContent.includes('配置此卡提醒'));
        if (!jump) throw new Error('missing 配置此卡提醒 shortcut');
        jump.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));

      const filteredBanner = await evalJson<string | null>(
        `document.querySelector('[data-testid="notif-topic-filter-banner"]')?.textContent ?? null`,
      );
      expect(filteredBanner).toContain('CPU Pulse Radar');

      // 2. Create a new rule via the editor UI
      await evalJson(`(() => {
        document.querySelector('[data-testid="notif-new-rule-btn"]')?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 150));

      await evalJson(`(() => {
        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const nameInput = document.querySelector('[aria-label="规则名称"]');
        const titleInput = document.querySelector('[aria-label="通知标题模板"]');
        if (!nameInput || !titleInput) throw new Error('missing rule editor inputs');
        setVal(nameInput, 'E2E CPU Alert');
        setVal(titleInput, 'E2E 告警 {{cpuPercent}}%');
      })()`);
      await new Promise((r) => setTimeout(r, 100));

      await evalJson(`(() => {
        const form = document.querySelector('[data-testid="notif-rule-editor"]');
        const saveBtn = Array.from(form.querySelectorAll('button')).find((b) => b.textContent?.includes('保存规则'));
        saveBtn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));

      const ruleListText = await evalJson<string>(
        `document.querySelector('[data-testid="notifications-settings-tab"]')?.textContent ?? ''`,
      );
      expect(ruleListText).toContain('E2E CPU Alert');

      // 3. Test-fire the newly created rule & verify history + card highlight
      await evalJson(`(() => {
        const cards = Array.from(document.querySelectorAll('.notif-rule-card'));
        const card = cards.find((c) => c.textContent?.includes('E2E CPU Alert'));
        if (!card) throw new Error('missing E2E CPU Alert card');
        const btn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('测试触发'));
        btn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));

      const afterTestFire = await evalJson<{
        historyText: string;
        highlighted: string | null;
      }>(`(() => ({
        historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
        highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
      }))()`);
      expect(afterTestFire.historyText).toContain('E2E 告警');
      expect(afterTestFire.highlighted).toBe('true');

      // 4. Toggle global mute on & clear history
      await evalJson(`(() => {
        document.querySelector('[aria-label="全局静音"]')?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 150));

      const mutedState = await evalJson<boolean>(
        `Boolean(JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}').notificationsMuted)`,
      );
      expect(mutedState).toBe(true);

      await evalJson(`(() => {
        const box = document.querySelector('[data-testid="notif-history-box"]');
        const clearBtn = Array.from(box.querySelectorAll('button')).find((b) => b.textContent?.includes('清空历史'));
        clearBtn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 200));

      const afterClear = await evalJson<{
        historyText: string;
        highlighted: string | null;
      }>(`(() => ({
        historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
        highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
      }))()`);
      expect(afterClear.historyText).toContain('暂无通知触发记录');
      expect(afterClear.highlighted).toBe('false');

      expect(errors).toEqual([]);
    } finally {
      cdp?.close();
      chromeProc?.kill('SIGTERM');
      await server.close();
      await new Promise((r) => setTimeout(r, 200));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Chrome profile cleanup
      }
    }
  }, 20000);
});
