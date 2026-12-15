import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BusEvent, BusTestPushResult, RuntimeInfo } from '@contracts';
import { TAURI_COMMANDS, sendTestPush } from '@platform/api';
import { tauriTransport } from '@platform/api/tauriTransport';
import { buildPreviewDemoBusEvents } from '@platform/preview/previewRuntime';
import { previewTransport } from '@platform/preview/previewTransport';
import { getDictionary } from '@shared/i18n';
import { sendTestBusPush } from '../src/app/busHandlers';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('L1: Unified Test Bus Push & Preview Isolation (Issue #427 / #442)', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
    if (originalFetch === undefined) {
      delete (globalThis as { fetch?: unknown }).fetch;
    } else {
      globalThis.fetch = originalFetch;
    }
  });

  it('builds demo bus events inside platform/preview with expected topics, ranges, and copy', () => {
    const lowEvents = buildPreviewDemoBusEvents(1_700_000_000_000, () => 0);
    expect(lowEvents.map((e) => e.topic)).toEqual([
      'system.pulse',
      'system.metrics',
      'focus.timer',
      'alerts.webhook',
      'ops.cockpit',
      'agent.tasks.push',
    ]);
    for (const evt of lowEvents) {
      expect(evt.source).toBe('preview:push');
      expect(evt.ts).toBe(1_700_000_000_000);
    }
    expect(lowEvents[0].payload).toEqual({ value: 20, cpuPercent: 20, status: 'ok' });
    expect(lowEvents[1].payload).toEqual({
      service: 'Pulse Core',
      status: 'healthy',
      latencyMs: 4,
    });
    expect(lowEvents[2].payload).toEqual({
      mode: 'focus',
      label: 'Deep Work',
      remainingSec: 300,
      totalSec: 1500,
      cycle: 3,
    });
    expect(lowEvents[3].payload).toEqual({
      title: 'Release Build #42',
      detail: 'macOS + Win green',
      severity: 'ok',
    });
    expect(lowEvents[5].payload).toEqual({
      engine: 'claude',
      sessionId: 'preview-sim-1',
      status: 'running',
      label: 'Running preview check',
      updatedAt: 1_700_000_000_000,
    });

    const highEvents = buildPreviewDemoBusEvents(1_700_000_001_000, () => 0.9999);
    expect(highEvents[0].payload).toEqual({ value: 94, cpuPercent: 94, status: 'error' });
    expect(highEvents[1].payload).toEqual({
      service: 'Pulse Core',
      status: 'degraded',
      latencyMs: 28,
    });
    expect(highEvents[2].payload).toEqual({
      mode: 'break',
      label: 'Short Break',
      remainingSec: 1399,
      totalSec: 1500,
      cycle: 3,
    });
    expect(highEvents[3].payload).toEqual({
      title: 'High Load Spike',
      detail: 'CPU 94% spike',
      severity: 'warning',
    });
    expect(highEvents[5].payload).toEqual({
      engine: 'opencode',
      sessionId: 'preview-sim-1',
      status: 'waiting',
      label: 'Approve simulated diff',
      updatedAt: 1_700_000_001_000,
    });
  });

  it('emits demo bus events through previewTransport bus_send_test_push and routes tauriTransport via IPC', async () => {
    const received: BusEvent[] = [];
    const conn = previewTransport.connectBusSocket('', {
      onWidgetVerifyRequest: vi.fn(),
      onWidgetContextRequest: vi.fn(),
      onNotificationFired: vi.fn(),
      onAcpRoutingUpdated: vi.fn(),
      onBusEvent: (evt) => {
        received.push(evt);
      },
    });

    try {
      const result = await previewTransport.invoke(TAURI_COMMANDS.busSendTestPush);
      expect(result.sentCount).toBe(6);
      expect(result.events).toHaveLength(6);
      expect(received.map((e) => e.topic)).toEqual([
        'system.pulse',
        'system.metrics',
        'focus.timer',
        'alerts.webhook',
        'ops.cockpit',
        'agent.tasks.push',
      ]);
      for (const evt of received) {
        expect(evt.source).toBe('preview:push');
      }
    } finally {
      conn.close();
    }

    const tauriInvokeMock = vi.fn(async (cmd: string) => {
      if (cmd === TAURI_COMMANDS.busSendTestPush) {
        return { sentCount: 4, events: [] };
      }
      return null;
    });
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI_INTERNALS__: { invoke: tauriInvokeMock } },
      configurable: true,
      writable: true,
    });

    const tauriResult = await tauriTransport.invoke(TAURI_COMMANDS.busSendTestPush);
    expect(tauriResult.sentCount).toBe(4);
    expect(tauriInvokeMock).toHaveBeenCalledTimes(1);
    expect(tauriInvokeMock.mock.calls[0]?.[0]).toBe(TAURI_COMMANDS.busSendTestPush);
  });

  it('routes sendTestBusPush via sendTestPush in both preview and Tauri modes without calling fetch', async () => {
    const received: BusEvent[] = [];
    const conn = previewTransport.connectBusSocket('', {
      onWidgetVerifyRequest: vi.fn(),
      onWidgetContextRequest: vi.fn(),
      onNotificationFired: vi.fn(),
      onAcpRoutingUpdated: vi.fn(),
      onBusEvent: (evt) => {
        received.push(evt);
      },
    });
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const showToastPreview = vi.fn();
    try {
      await sendTestBusPush({
        runtime: null,
        locale: 'en-US',
        showToast: showToastPreview,
      });
      expect(received).toHaveLength(6);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(showToastPreview).toHaveBeenCalledWith(
        getDictionary('en-US').toasts.sentTestPushPreview,
      );
    } finally {
      conn.close();
    }

    const tauriInvokeMock = vi.fn<(cmd: string) => Promise<BusTestPushResult>>(async () => ({
      sentCount: 4,
      events: [
        { topic: 'system.pulse', payload: { value: 42, status: 'ok' }, ts: 1, source: 'ui:test_push' },
      ],
    }));
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI_INTERNALS__: { invoke: tauriInvokeMock } },
      configurable: true,
      writable: true,
    });

    const previewEventsDuringTauri: BusEvent[] = [];
    const previewConn = previewTransport.connectBusSocket('', {
      onWidgetVerifyRequest: vi.fn(),
      onWidgetContextRequest: vi.fn(),
      onNotificationFired: vi.fn(),
      onAcpRoutingUpdated: vi.fn(),
      onBusEvent: (evt) => {
        previewEventsDuringTauri.push(evt);
      },
    });
    try {
      await sendTestPush();
      expect(tauriInvokeMock).toHaveBeenCalledTimes(1);
      expect(tauriInvokeMock.mock.calls[0]?.[0]).toBe(TAURI_COMMANDS.busSendTestPush);

      const runtime: RuntimeInfo = {
        baseUrl: 'http://127.0.0.1:4820',
        wsUrl: 'ws://127.0.0.1:4820/ws',
        mcpUrl: 'http://127.0.0.1:4820/mcp',
        token: 'secret-token',
      };
      const showToastTauri = vi.fn();
      await sendTestBusPush({
        runtime,
        locale: 'zh-CN',
        showToast: showToastTauri,
      });
      expect(tauriInvokeMock).toHaveBeenCalledTimes(2);
      expect(previewEventsDuringTauri).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(showToastTauri).toHaveBeenCalledWith(getDictionary('zh-CN').toasts.sentTestPush);
    } finally {
      previewConn.close();
    }
  });

  it('keeps demo event generation, raw fetch, and preview:push source out of src/app and src/features', () => {
    const root = process.cwd();
    const appAndFeatureFiles = [
      ...collectTsFiles(path.join(root, 'src', 'app')),
      ...collectTsFiles(path.join(root, 'src', 'features')),
    ];
    for (const file of appAndFeatureFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(root, file);
      expect(content, `${rel} must not reference simulateDemoBusPush`).not.toContain(
        'simulateDemoBusPush',
      );
      expect(content, `${rel} must not contain preview:push demo source`).not.toContain(
        'preview:push',
      );
      expect(content, `${rel} must not call fetch() directly`).not.toMatch(/\bfetch\s*\(/);
      expect(content, `${rel} must not construct WebSocket directly`).not.toMatch(
        /\bnew\s+WebSocket\s*\(/,
      );
    }
  });
});
