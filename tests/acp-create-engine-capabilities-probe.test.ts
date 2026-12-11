import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadAcpCreateDefaults,
  recordAcpEngineRuntimePreferences,
  recordAcpSessionCreatedDefaults,
  type StorageLike,
} from '../src/canvas-runtime/acpCreateDefaults';
import { AddAcpSessionSection } from '../src/components/AddAcpSessionSection';
import {
  AcpEngineCapabilitiesProbeCoordinator,
  shouldAutoProbeEngineCapabilities,
  type AcpEngineCapabilitiesProbeDto,
  type AcpProbeInvokeFn,
  type EngineCapabilitiesProbeState,
} from '../src/hooks/useAcpEngineCapabilitiesProbe';
import { I18nProvider } from '../src/i18n';
import type { DetectedAcpAgent } from '../src/theme/agentConfig';

function createMemoryStorage(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (key: string) => raw.get(key) ?? null,
    setItem: (key: string, value: string) => {
      raw.set(key, value);
    },
    removeItem: (key: string) => {
      raw.delete(key);
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('Issue #343: ACP create-form engine capabilities probe (Tier 1)', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = createMemoryStorage();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: store,
      },
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('auto-probes installed Tauri engine with missing cache, shows loading state, writes cache back without overwriting manual selection', async () => {
    const storage = createMemoryStorage();
    // Seed an existing manual selection on `claude` without cached candidate lists
    recordAcpEngineRuntimePreferences(
      {
        engine: 'claude',
        modelId: 'claude-opus-4-1',
        thoughtLevel: 'max',
        rememberSelection: true,
      },
      storage,
    );

    const deferred = createDeferred<AcpEngineCapabilitiesProbeDto>();
    const probeInvoke = vi.fn<AcpProbeInvokeFn>(() => deferred.promise);
    const states: EngineCapabilitiesProbeState[] = [];
    const defaultsUpdates: ReturnType<typeof loadAcpCreateDefaults>[] = [];

    const coord = new AcpEngineCapabilitiesProbeCoordinator({
      debounceMs: 0,
      probeInvoke,
      storage,
      onStateChange: (s) => states.push(s),
      onDefaultsUpdated: (d) => defaultsUpdates.push(d),
    });

    coord.syncContext({
      engineKey: 'claude',
      cwd: '  /tmp/project-claude  ',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: true,
    });

    expect(states.some((s) => s.probing && s.probingEngine === 'claude')).toBe(true);
    expect(probeInvoke).toHaveBeenCalledTimes(1);
    expect(probeInvoke).toHaveBeenCalledWith('acp_probe_engine_capabilities', {
      args: { engine: 'claude', cwd: '/tmp/project-claude' },
    });

    deferred.resolve({
      engine: 'claude',
      availableModels: [
        { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
        { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' },
      ],
      currentModelId: 'claude-sonnet-4-5',
      availableThoughtLevels: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
      currentThoughtLevel: 'high',
    });

    await flushMicrotasks();

    expect(coord.getState()).toEqual({
      probing: false,
      probingEngine: null,
      probeFailed: false,
    });
    expect(defaultsUpdates).toHaveLength(1);

    const saved = loadAcpCreateDefaults(storage);
    expect(saved.perEngine.claude?.cachedModels?.map((m) => m.modelId)).toEqual([
      'claude-sonnet-4-5',
      'claude-opus-4-1',
    ]);
    expect(saved.perEngine.claude?.cachedThoughtLevels?.map((t) => t.value)).toEqual([
      'low',
      'high',
    ]);
    // Remembered manual selection must NOT be overwritten by probe writeback
    expect(saved.perEngine.claude?.modelId).toBe('claude-opus-4-1');
    expect(saved.perEngine.claude?.thoughtLevel).toBe('max');

    coord.dispose();
  });

  it('discards stale responses on rapid engine switching (agy -> claude -> codex) without cross-engine pollution', async () => {
    const storage = createMemoryStorage();
    const agyDeferred = createDeferred<AcpEngineCapabilitiesProbeDto>();
    const claudeDeferred = createDeferred<AcpEngineCapabilitiesProbeDto>();
    const codexDeferred = createDeferred<AcpEngineCapabilitiesProbeDto>();

    const probeInvoke = vi.fn<AcpProbeInvokeFn>((_cmd, { args }) => {
      if (args.engine === 'agy') return agyDeferred.promise;
      if (args.engine === 'claude') return claudeDeferred.promise;
      return codexDeferred.promise;
    });

    const coord = new AcpEngineCapabilitiesProbeCoordinator({
      debounceMs: 0,
      probeInvoke,
      storage,
    });

    coord.syncContext({
      engineKey: 'agy',
      cwd: '/tmp/repo',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: true,
    });
    coord.syncContext({
      engineKey: 'claude',
      cwd: '/tmp/repo',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: true,
    });
    coord.syncContext({
      engineKey: 'codex',
      cwd: '/tmp/repo',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: true,
    });

    expect(coord.getState().probing).toBe(true);
    expect(coord.getState().probingEngine).toBe('codex');

    // Stale claude & agy responses resolve after user already switched to codex
    claudeDeferred.resolve({
      engine: 'claude',
      availableModels: [{ modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      availableThoughtLevels: [{ value: 'max', name: 'Max' }],
    });
    agyDeferred.resolve({
      engine: 'agy',
      availableModels: [{ modelId: 'agy-secret-model', name: 'AGY Model' }],
      availableThoughtLevels: [],
    });
    await flushMicrotasks();

    // Codex must still be probing, and stale responses must NOT be written into cache
    expect(coord.getState().probing).toBe(true);
    expect(coord.getState().probingEngine).toBe('codex');
    const midSaved = loadAcpCreateDefaults(storage);
    expect(midSaved.perEngine.claude).toBeUndefined();
    expect(midSaved.perEngine.agy).toBeUndefined();
    expect(midSaved.perEngine.codex).toBeUndefined();

    // Now codex resolves
    codexDeferred.resolve({
      engine: 'codex',
      availableModels: [{ modelId: 'gpt-5.4', name: 'GPT-5.4' }],
      availableThoughtLevels: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    });
    await flushMicrotasks();

    expect(coord.getState()).toEqual({
      probing: false,
      probingEngine: null,
      probeFailed: false,
    });
    const finalSaved = loadAcpCreateDefaults(storage);
    expect(finalSaved.perEngine.codex?.cachedModels?.map((m) => m.modelId)).toEqual(['gpt-5.4']);
    expect(finalSaved.perEngine.claude).toBeUndefined();
    expect(finalSaved.perEngine.agy).toBeUndefined();

    coord.dispose();
  });

  it('debounces ultra-fast engine switching before spawning probes', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const probeInvoke = vi.fn<AcpProbeInvokeFn>(async (_cmd, { args }) => ({
        engine: args.engine,
        availableModels: [{ modelId: 'gpt-5.4', name: 'GPT-5.4' }],
        availableThoughtLevels: [],
      }));

      const coord = new AcpEngineCapabilitiesProbeCoordinator({
        debounceMs: 60,
        probeInvoke,
        storage,
      });

      coord.syncContext({
        engineKey: 'agy',
        cwd: '/tmp/repo',
        detectedInstalled: true,
        hasCachedModels: false,
        isTauriRuntime: true,
      });
      await vi.advanceTimersByTimeAsync(20);
      coord.syncContext({
        engineKey: 'claude',
        cwd: '/tmp/repo',
        detectedInstalled: true,
        hasCachedModels: false,
        isTauriRuntime: true,
      });
      await vi.advanceTimersByTimeAsync(20);
      coord.syncContext({
        engineKey: 'codex',
        cwd: '/tmp/repo',
        detectedInstalled: true,
        hasCachedModels: false,
        isTauriRuntime: true,
      });

      expect(probeInvoke).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(65);
      expect(probeInvoke).toHaveBeenCalledTimes(1);
      expect(probeInvoke).toHaveBeenCalledWith('acp_probe_engine_capabilities', {
        args: { engine: 'codex', cwd: '/tmp/repo' },
      });

      coord.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never probes uninstalled engines or non-Tauri runtimes, and gracefully degrades on probe errors', async () => {
    const storage = createMemoryStorage();
    const probeInvoke = vi.fn<AcpProbeInvokeFn>().mockRejectedValue(
      new Error('Serde error: JSON-RPC spawn failed at line 1'),
    );

    const coord = new AcpEngineCapabilitiesProbeCoordinator({
      debounceMs: 0,
      probeInvoke,
      storage,
    });

    // Uninstalled engine -> never invokes
    coord.syncContext({
      engineKey: 'dsh',
      cwd: '/tmp/repo',
      detectedInstalled: false,
      hasCachedModels: false,
      isTauriRuntime: true,
    });
    expect(probeInvoke).not.toHaveBeenCalled();
    expect(coord.refresh('/tmp/repo')).toBe(false);
    expect(coord.getState().probing).toBe(false);

    // Browser preview -> never invokes
    coord.syncContext({
      engineKey: 'codex',
      cwd: '/tmp/repo',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: false,
    });
    expect(probeInvoke).not.toHaveBeenCalled();

    // Installed Tauri engine whose probe rejects -> sets probeFailed without throwing
    coord.syncContext({
      engineKey: 'claude',
      cwd: '/tmp/repo',
      detectedInstalled: true,
      hasCachedModels: false,
      isTauriRuntime: true,
    });
    await flushMicrotasks();

    expect(probeInvoke).toHaveBeenCalledTimes(1);
    expect(coord.getState()).toEqual({
      probing: false,
      probingEngine: null,
      probeFailed: true,
    });

    // Manual refresh retries immediately even after earlier failure
    probeInvoke.mockResolvedValueOnce({
      engine: 'claude',
      availableModels: [{ modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      availableThoughtLevels: [],
    });
    expect(coord.refresh('')).toBe(true);
    expect(probeInvoke).toHaveBeenLastCalledWith('acp_probe_engine_capabilities', {
      args: { engine: 'claude', cwd: null },
    });
    await flushMicrotasks();

    expect(coord.getState()).toEqual({
      probing: false,
      probingEngine: null,
      probeFailed: false,
    });
    expect(loadAcpCreateDefaults(storage).perEngine.claude?.cachedModels).toHaveLength(1);

    expect(
      shouldAutoProbeEngineCapabilities({
        engineKey: 'claude',
        detectedInstalled: true,
        hasCachedModels: true,
        isTauriRuntime: true,
        alreadyAttempted: false,
      }),
    ).toBe(false);

    coord.dispose();
  });

  it('omits empty thought-level select when engine returns models without thought levels and keeps create button usable', () => {
    recordAcpSessionCreatedDefaults({
      engine: 'opencode',
      cwd: '/tmp/opencode-repo',
      availableModels: [
        { modelId: 'opencode-fast', name: 'OpenCode Fast' },
        { modelId: 'opencode-pro', name: 'OpenCode Pro' },
      ],
      availableThoughtLevels: [],
    });

    const agents: DetectedAcpAgent[] = [
      { id: 'opencode', label: 'OpenCode', command: 'opencode', args: ['acp'], installed: true },
    ];

    // Simulate Tauri runtime in window for SSR rendering check
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        ...(globalThis.window as unknown as Record<string, unknown>),
        __TAURI_INTERNALS__: {},
      },
    });

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AddAcpSessionSection, {
          agents,
          defaultCwd: '/tmp/opencode-repo',
          onCreateSessionCard: vi.fn().mockResolvedValue(null),
        }),
      ),
    );
    expect(zhHtml).toContain('data-testid="add-acp-model-select"');
    expect(zhHtml).not.toContain('data-testid="add-acp-thought-level-select"');
    expect(zhHtml).toContain('data-testid="add-acp-probe-refresh-btn"');
    expect(zhHtml).toContain('重新检测');
    expect(zhHtml).toContain('type="submit"');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AddAcpSessionSection, {
          agents,
          defaultCwd: '/tmp/opencode-repo',
          onCreateSessionCard: vi.fn().mockResolvedValue(null),
        }),
      ),
    );
    expect(enHtml).toContain('Re-detect');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
