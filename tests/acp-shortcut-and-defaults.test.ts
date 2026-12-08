import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACP_CREATE_DEFAULTS_STORAGE_KEY,
  ACP_CREATE_DEFAULTS_VERSION,
  createEmptyAcpCreateDefaults,
  loadAcpCreateDefaults,
  parseAcpCreateDefaults,
  recordAcpEngineRuntimePreferences,
  recordAcpSessionCreatedDefaults,
  resolveEngineCandidates,
  resolveInitialAcpCreateFormValues,
  saveAcpCreateDefaults,
  type StorageLike,
} from '../src/canvas-runtime/acpCreateDefaults';
import {
  getNewAcpSessionShortcutHint,
  isNewAcpSessionShortcut,
} from '../src/canvas-runtime/canvasShortcuts';
import { buildCommandPaletteItems } from '../src/canvas-runtime/commandPalette';
import { AddAcpSessionSection } from '../src/components/AddAcpSessionSection';
import type { AcpSessionCardRecord } from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';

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

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-test-1',
    canvasId: 'default',
    title: 'Codex · repo',
    engine: 'codex',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: null,
    model: 'gpt-5.4',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 360,
    h: 440,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: 'gpt-5.4',
    availableModels: [
      { modelId: 'gpt-5.4', name: 'GPT-5.4' },
      { modelId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
    ],
    modelSwitchSupported: true,
    thoughtLevel: 'high',
    availableThoughtLevels: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
    thoughtLevelSwitchSupported: true,
    permissionMode: 'ask',
    autoDeliverArtifacts: false,
    promptCapabilities: null,
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe('Issue #250: ACP New Session Shortcut & Persistent Create Defaults (Tier 1)', () => {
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

  it('matches Cmd+N and Ctrl+N while rejecting Alt/Shift/IME and unrelated keys', () => {
    expect(
      isNewAcpSessionShortcut({
        key: 'n',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);

    expect(
      isNewAcpSessionShortcut({
        key: 'N',
        code: 'KeyN',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);

    expect(
      isNewAcpSessionShortcut({
        key: 'Dead',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);

    // Rejects missing Cmd/Ctrl, extra modifiers, IME composition, or wrong keys
    expect(
      isNewAcpSessionShortcut({
        key: 'n',
        code: 'KeyN',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(false);

    expect(
      isNewAcpSessionShortcut({
        key: 'n',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe(false);

    expect(
      isNewAcpSessionShortcut({
        key: 'N',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(false);

    expect(
      isNewAcpSessionShortcut({
        key: 'n',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: true,
      }),
    ).toBe(false);

    expect(
      isNewAcpSessionShortcut({
        key: 'k',
        code: 'KeyK',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(false);

    expect(getNewAcpSessionShortcutHint(true)).toBe('⌘N');
    expect(getNewAcpSessionShortcutHint(false)).toBe('Ctrl+N');
  });

  it('persists and reloads global and per-engine ACP creation defaults with strict engine isolation', () => {
    const storage = createMemoryStorage();
    expect(loadAcpCreateDefaults(storage)).toEqual(createEmptyAcpCreateDefaults());

    recordAcpSessionCreatedDefaults(
      {
        engine: 'codex',
        cwd: '/Users/dev/project-codex',
        permissionMode: 'auto_session',
        autoDeliverArtifacts: true,
        modelId: 'gpt-5.4-mini',
        thoughtLevel: 'high',
        availableModels: [
          { modelId: 'gpt-5.4', name: 'GPT-5.4' },
          { modelId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
        ],
        availableThoughtLevels: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      },
      storage,
    );

    const afterCodex = loadAcpCreateDefaults(storage);
    expect(afterCodex.version).toBe(ACP_CREATE_DEFAULTS_VERSION);
    expect(afterCodex.cwd).toBe('/Users/dev/project-codex');
    expect(afterCodex.engine).toBe('codex');
    expect(afterCodex.permissionMode).toBe('auto_session');
    expect(afterCodex.autoDeliverArtifacts).toBe(true);
    expect(afterCodex.perEngine.codex).toMatchObject({
      modelId: 'gpt-5.4-mini',
      thoughtLevel: 'high',
    });
    expect(afterCodex.perEngine.claude).toBeUndefined();

    // Record Claude session with different model/thoughtLevel; codex perEngine must stay intact
    recordAcpSessionCreatedDefaults(
      {
        engine: 'claude-code',
        cwd: '/Users/dev/project-claude',
        permissionMode: 'read_only',
        autoDeliverArtifacts: false,
        modelId: 'claude-opus-4-1',
        thoughtLevel: 'max',
      },
      storage,
    );

    const afterClaude = loadAcpCreateDefaults(storage);
    expect(afterClaude.engine).toBe('claude');
    expect(afterClaude.cwd).toBe('/Users/dev/project-claude');
    expect(afterClaude.permissionMode).toBe('read_only');
    expect(afterClaude.autoDeliverArtifacts).toBe(false);
    expect(afterClaude.perEngine.claude?.modelId).toBe('claude-opus-4-1');
    expect(afterClaude.perEngine.claude?.thoughtLevel).toBe('max');
    expect(afterClaude.perEngine.codex?.modelId).toBe('gpt-5.4-mini');
    expect(afterClaude.perEngine.codex?.thoughtLevel).toBe('high');

    // Explicit Engine Default (null / '') clears only the target engine's model/thoughtLevel
    recordAcpSessionCreatedDefaults(
      {
        engine: 'claude',
        cwd: '/Users/dev/project-claude',
        modelId: null,
        thoughtLevel: '',
      },
      storage,
    );
    const afterResetClaude = loadAcpCreateDefaults(storage);
    expect(afterResetClaude.perEngine.claude?.modelId).toBeNull();
    expect(afterResetClaude.perEngine.claude?.thoughtLevel).toBeNull();
    expect(afterResetClaude.perEngine.codex?.modelId).toBe('gpt-5.4-mini');
  });

  it('syncs per-engine model/thoughtLevel selections and passive metadata caches independently', () => {
    const storage = createMemoryStorage();

    // Passive metadata sync caches candidates without imposing a forced selection
    recordAcpEngineRuntimePreferences(
      {
        engine: 'dsh',
        availableModels: [
          { modelId: 'dsh-flash', name: 'DSH Flash' },
          { modelId: 'dsh-pro', name: 'DSH Pro' },
        ],
        availableThoughtLevels: [
          { value: 'low', name: 'Low' },
          { value: 'max', name: 'Max' },
        ],
        rememberSelection: false,
      },
      storage,
    );

    const afterMeta = loadAcpCreateDefaults(storage);
    expect(afterMeta.perEngine.dsh?.modelId).toBeUndefined();
    expect(afterMeta.perEngine.dsh?.cachedModels?.map((m) => m.modelId)).toEqual([
      'dsh-flash',
      'dsh-pro',
    ]);
    expect(afterMeta.perEngine.dsh?.cachedThoughtLevels?.map((t) => t.value)).toEqual([
      'low',
      'max',
    ]);

    // Active card switch remembers modelId + thoughtLevel for that engine
    recordAcpEngineRuntimePreferences(
      {
        engine: 'dsh',
        modelId: 'dsh-pro',
        thoughtLevel: 'max',
        rememberSelection: true,
      },
      storage,
    );
    const afterSwitch = loadAcpCreateDefaults(storage);
    expect(afterSwitch.perEngine.dsh?.modelId).toBe('dsh-pro');
    expect(afterSwitch.perEngine.dsh?.thoughtLevel).toBe('max');
    expect(afterSwitch.perEngine.dsh?.cachedModels?.length).toBe(2);
  });

  it('recovers gracefully from corrupted, invalid, or throwing storage payloads', () => {
    const storage = createMemoryStorage();
    storage.setItem(ACP_CREATE_DEFAULTS_STORAGE_KEY, '{not-valid-json');
    expect(loadAcpCreateDefaults(storage)).toEqual(createEmptyAcpCreateDefaults());

    storage.setItem(ACP_CREATE_DEFAULTS_STORAGE_KEY, JSON.stringify(['unexpected-array']));
    expect(loadAcpCreateDefaults(storage)).toEqual(createEmptyAcpCreateDefaults());

    expect(parseAcpCreateDefaults({ version: 0, cwd: '/tmp/bad' })).toEqual(
      createEmptyAcpCreateDefaults(),
    );

    // Partial corruption inside fields is sanitized while preserving valid fields
    const sanitized = parseAcpCreateDefaults({
      version: 1,
      cwd: '  /tmp/valid-dir  ',
      engine: 'codex-acp',
      permissionMode: 'invalid_mode',
      autoDeliverArtifacts: 'not-a-boolean',
      perEngine: {
        codex: {
          modelId: ' gpt-5.4 ',
          thoughtLevel: 123,
          cachedModels: [
            { modelId: 'gpt-5.4', name: 'GPT-5.4' },
            { modelId: 'gpt-5.4', name: 'Duplicate' },
            { modelId: '   ', name: 'Empty' },
          ],
          cachedThoughtLevels: [{ value: 'high' }, null],
        },
        badEntry: 'not-an-object',
      },
    });
    expect(sanitized.cwd).toBe('/tmp/valid-dir');
    expect(sanitized.engine).toBe('codex');
    expect(sanitized.permissionMode).toBeUndefined();
    expect(sanitized.autoDeliverArtifacts).toBeUndefined();
    expect(sanitized.perEngine.codex).toEqual({
      modelId: 'gpt-5.4',
      cachedModels: [{ modelId: 'gpt-5.4', name: 'GPT-5.4' }],
      cachedThoughtLevels: [{ value: 'high', name: 'high' }],
    });

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(loadAcpCreateDefaults(throwingStorage)).toEqual(createEmptyAcpCreateDefaults());
    expect(() => saveAcpCreateDefaults(sanitized, throwingStorage)).not.toThrow();
  });

  it('resolves initial form values with proper cwd, engine, permission, and candidate fallbacks', () => {
    const empty = createEmptyAcpCreateDefaults();
    const fallbackRecent = resolveInitialAcpCreateFormValues({
      stored: empty,
      defaultEngine: 'opencode',
      defaultCwd: '/tmp/default',
      recentCwds: ['/tmp/recent-first', '/tmp/recent-second'],
      defaultPermissionMode: 'plan',
      defaultAutoDeliverArtifacts: true,
    });
    expect(fallbackRecent).toMatchObject({
      engine: 'opencode',
      cwd: '/tmp/recent-first',
      permissionMode: 'read_only',
      autoDeliverArtifacts: true,
      modelId: '',
      thoughtLevel: '',
      hasStoredCwd: false,
      hasStoredPermissionMode: false,
      hasStoredAutoDeliverArtifacts: false,
    });

    const fallbackDefaultCwd = resolveInitialAcpCreateFormValues({
      stored: empty,
      defaultCwd: '/tmp/default',
      recentCwds: [],
    });
    expect(fallbackDefaultCwd.cwd).toBe('/tmp/default');
    expect(fallbackDefaultCwd.engine).toBe('claude');

    const stored = parseAcpCreateDefaults({
      version: 1,
      cwd: '/tmp/remembered',
      engine: 'codex',
      permissionMode: 'auto_session',
      autoDeliverArtifacts: true,
      perEngine: {
        codex: { modelId: 'gpt-5.4-mini', thoughtLevel: 'high' },
      },
    });
    const resolved = resolveInitialAcpCreateFormValues({
      stored,
      defaultEngine: 'claude',
      defaultCwd: '/tmp/default',
      recentCwds: ['/tmp/recent-first'],
      defaultPermissionMode: 'ask',
      defaultAutoDeliverArtifacts: false,
    });
    expect(resolved).toMatchObject({
      engine: 'codex',
      cwd: '/tmp/remembered',
      permissionMode: 'auto_session',
      autoDeliverArtifacts: true,
      modelId: 'gpt-5.4-mini',
      thoughtLevel: 'high',
      hasStoredCwd: true,
      hasStoredPermissionMode: true,
      hasStoredAutoDeliverArtifacts: true,
    });

    // Tauri mode uses only live sessions + cached entries (never synthetic preview presets)
    const tauriEmpty = resolveEngineCandidates({
      engine: 'claude',
      stored: empty,
      sessions: [],
      isTauriRuntime: true,
    });
    expect(tauriEmpty).toEqual({ models: [], thoughtLevels: [] });

    const tauriFromSession = resolveEngineCandidates({
      engine: 'codex',
      stored: empty,
      sessions: [makeSession()],
      isTauriRuntime: true,
    });
    expect(tauriFromSession.models.map((m) => m.modelId)).toEqual(['gpt-5.4', 'gpt-5.4-mini']);
    expect(tauriFromSession.thoughtLevels.map((t) => t.value)).toEqual(['low', 'high']);

    // Browser preview exposes switchable presets for Codex but hides non-switchable AGY
    const previewCodex = resolveEngineCandidates({
      engine: 'codex',
      stored: empty,
      sessions: [],
      isTauriRuntime: false,
    });
    expect(previewCodex.models.length).toBeGreaterThan(1);
    expect(previewCodex.thoughtLevels.length).toBeGreaterThan(1);

    const previewAgy = resolveEngineCandidates({
      engine: 'agy',
      stored: empty,
      sessions: [],
      isTauriRuntime: false,
    });
    expect(previewAgy).toEqual({ models: [], thoughtLevels: [] });
  });

  it('shows platform shortcut hints in Command Palette and AddAcpSessionSection with remembered defaults', () => {
    const macItems = buildCommandPaletteItems({
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      activeCanvasId: 'default',
      bundles: [],
      sessions: [],
      activeThemeId: 'obsidian',
      acpDrawerOpen: false,
      unreadNotificationCount: 0,
      pendingHitlCount: 0,
      developerMode: false,
      locale: 'zh-CN',
      isMac: true,
    });
    expect(macItems.find((i) => i.id === 'action:new-acp-session')?.shortcutHint).toBe('⌘N');

    const winItems = buildCommandPaletteItems({
      canvases: [{ id: 'default', name: 'Default Canvas', sortOrder: 0 }],
      activeCanvasId: 'default',
      bundles: [],
      sessions: [],
      activeThemeId: 'obsidian',
      acpDrawerOpen: false,
      unreadNotificationCount: 0,
      pendingHitlCount: 0,
      developerMode: false,
      locale: 'en-US',
      isMac: false,
    });
    expect(winItems.find((i) => i.id === 'action:new-acp-session')?.shortcutHint).toBe('Ctrl+N');

    // Seed remembered Codex defaults in localStorage and verify AddAcpSessionSection SSR hydration
    recordAcpSessionCreatedDefaults({
      engine: 'codex',
      cwd: '/tmp/remembered-codex',
      permissionMode: 'auto_session',
      autoDeliverArtifacts: true,
      modelId: 'gpt-5.4-mini',
      thoughtLevel: 'xhigh',
    });

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AddAcpSessionSection, {
          agents: [],
          defaultCwd: '/tmp/fallback',
          onCreateSessionCard: vi.fn().mockResolvedValue(null),
        }),
      ),
    );
    expect(zhHtml).toContain('data-testid="add-acp-shortcut-badge"');
    expect(zhHtml).toContain('value="/tmp/remembered-codex"');
    expect(zhHtml).toContain('data-engine-id="codex" class="add-card-acp-engine-chip is-selected"');
    expect(zhHtml).toContain('data-testid="add-acp-model-select"');
    expect(zhHtml).toContain('data-testid="add-acp-thought-level-select"');
    expect(zhHtml).toContain('引擎默认');
    expect(zhHtml).toContain('data-testid="add-acp-perm-mode-auto_session" data-permission-mode="auto_session" data-active="true"');
    expect(zhHtml).toContain('data-testid="add-acp-auto-deliver-toggle" data-active="true"');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AddAcpSessionSection, {
          agents: [],
          defaultCwd: '/tmp/fallback',
          onCreateSessionCard: vi.fn().mockResolvedValue(null),
        }),
      ),
    );
    expect(enHtml).toContain('Engine default');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
