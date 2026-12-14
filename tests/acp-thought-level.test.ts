import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ACP_DRAWER_SESSION_ID, type AcpSessionCardRecord } from '@contracts';
import {
  AcpDrawer,
  AcpFocusModal,
} from '@features/agent';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { AcpSessionControls } from '@features/agent/session/components/AcpSessionControls';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { getPreviewEngineModelPreset } from '@features/agent/timeline/model/acp-timeline/metadata';
import {
  applyPreviewConfigPatch,
  buildDefaultPreviewDrawerRecord,
  buildPreviewSessionCardRecord,
  hydratePreviewSessionDefaults,
} from '@platform/preview/acpPreviewRuntime';
import { I18nProvider, getDictionary } from '@shared/i18n';

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-tl-1',
    canvasId: 'default',
    title: 'Codex · pulse-hub',
    engine: 'codex',
    command: null,
    args: [],
    cwd: '/tmp/pulse-hub',
    remoteSessionId: null,
    model: 'gpt-5.4',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 360,
    h: 280,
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
    thoughtLevel: 'medium',
    availableThoughtLevels: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High', description: 'Deep reasoning' },
      { value: 'xhigh', name: 'Extra High' },
    ],
    thoughtLevelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

describe('L1: ACP Thought Level (Thinking Intensity) Controls, Presets & Copy Guardrails (Issue #155)', () => {
  it('provides preview engine presets with thought levels for Claude/Codex/OpenCode and empty list for AGY', () => {
    for (const engine of ['claude', 'codex', 'opencode']) {
      const preset = getPreviewEngineModelPreset(engine);
      expect(preset.availableThoughtLevels.length).toBeGreaterThan(1);
      expect(preset.defaultThoughtLevel).toBeTruthy();
      expect(preset.thoughtLevelSwitchSupported).toBe(true);
    }

    const agy = getPreviewEngineModelPreset('agy');
    expect(agy.availableThoughtLevels).toEqual([]);
    expect(agy.defaultThoughtLevel).toBeNull();
    expect(agy.thoughtLevelSwitchSupported).toBe(false);
  });

  it('hydrates preview session records and clears thought levels when switching engine to AGY', () => {
    const created = buildPreviewSessionCardRecord({
      targetCanvasId: 'default',
      title: 'Claude · repo',
      effectiveEngine: 'claude',
      matchedAgent: undefined,
      cwd: '/tmp/repo',
      systemPrompt: null,
      parentSessionId: null,
      initialPermissionMode: 'ask',
      slot: { x: 60, y: 80, w: 360, h: 280, zIndex: 1 },
    });
    expect(created.thoughtLevel).toBe('medium');
    expect((created.availableThoughtLevels ?? []).length).toBeGreaterThan(1);
    expect(created.thoughtLevelSwitchSupported).toBe(true);

    const switchedToAgy = applyPreviewConfigPatch(created, 'agy', '/tmp/repo', 'AGY · repo');
    expect(switchedToAgy.thoughtLevel).toBeNull();
    expect(switchedToAgy.availableThoughtLevels).toEqual([]);
    expect(switchedToAgy.thoughtLevelSwitchSupported).toBe(false);

    const drawer = buildDefaultPreviewDrawerRecord('codex', '/tmp/repo', 'ask', 'default');
    expect(drawer.thoughtLevel).toBe('medium');
    expect((drawer.availableThoughtLevels ?? []).length).toBe(4);

    // Hydrating a legacy saved record without thoughtLevel fields restores engine defaults
    const legacy = makeSession({
      engine: 'codex',
      thoughtLevel: undefined,
      availableThoughtLevels: undefined,
      thoughtLevelSwitchSupported: undefined,
    });
    const [hydrated] = hydratePreviewSessionDefaults([legacy]);
    expect(hydrated.thoughtLevel).toBe('medium');
    expect((hydrated.availableThoughtLevels ?? []).length).toBe(4);
    expect(hydrated.thoughtLevelSwitchSupported).toBe(true);
  });

  it('renders thought-level select across card, focus, and drawer when multiple options are available', () => {
    const session = makeSession({ thoughtLevel: 'high' });
    const runtime = createInitialAcpRuntimeState('idle');

    for (const variant of ['card', 'focus', 'drawer'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(AcpSessionControls, {
            session,
            variant,
            onChangeModel: vi.fn(),
            onChangeThoughtLevel: vi.fn(),
            onChangePermissionMode: vi.fn(),
          }),
        ),
      );
      expect(html).toContain('data-testid="acp-thought-level-select"');
      expect(html).toMatch(/<option value="high"[^>]*selected=""[^>]*>High<\/option>/);
      expect(html).toContain('Extra High');
      // UI copy guardrail: zero internal protocol jargon in default user-facing labels
      expect(html).not.toContain('thought_level');
      expect(html).not.toContain('reasoning_effort');
      expect(html).not.toContain('configOptions');
    }

    // Full component checks for Card, FocusModal, and Drawer
    const cardHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session,
          runtime,
          isSelected: false,
          dragPreview: null,
          resizingPreview: null,
          onShiftSelectPointerDown: vi.fn(),
          onDragStart: vi.fn(),
          onResizeStart: vi.fn(),
          onOpenFocus: vi.fn(),
          onDelete: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onChangeModel: vi.fn(),
          onChangeThoughtLevel: vi.fn(),
          onChangePermissionMode: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(cardHtml).toContain('data-testid="acp-thought-level-select"');
    expect(cardHtml).toContain('Thinking');

    const focusHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusModal, {
          session,
          runtime,
          onClose: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onChangeModel: vi.fn(),
          onChangeThoughtLevel: vi.fn(),
          onChangePermissionMode: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(focusHtml).toContain('data-testid="acp-thought-level-select"');

    const drawerHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'codex', customCommand: '', customArgs: '' },
          drawerSession: makeSession({ sessionId: ACP_DRAWER_SESSION_ID, visible: false }),
          drawerRuntime: runtime,
          targetWidget: null,
          onClearTarget: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onChangeModel: vi.fn(),
          onChangeThoughtLevel: vi.fn(),
          onChangePermissionMode: vi.fn(),
          onOpenSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(drawerHtml).toContain('data-testid="acp-thought-level-select"');
  });

  it('renders zero thought-level controls for engines without thought levels (e.g. AGY) and readonly badge when fixed', () => {
    const agySession = makeSession({
      engine: 'agy',
      modelId: 'agy-default',
      availableModels: [{ modelId: 'agy-default', name: 'AGY Default' }],
      modelSwitchSupported: false,
      thoughtLevel: null,
      availableThoughtLevels: [],
      thoughtLevelSwitchSupported: false,
    });
    const agyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionControls, {
          session: agySession,
          variant: 'card',
          onChangeModel: vi.fn(),
          onChangeThoughtLevel: vi.fn(),
          onChangePermissionMode: vi.fn(),
        }),
      ),
    );
    expect(agyHtml).not.toContain('acp-thought-level-select');
    expect(agyHtml).not.toContain('acp-thought-level-readonly');
    expect(agyHtml).toContain('acp-model-readonly');

    const readonlySession = makeSession({
      thoughtLevel: 'high',
      availableThoughtLevels: [{ value: 'high', name: 'High' }],
      thoughtLevelSwitchSupported: false,
    });
    const readonlyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionControls, {
          session: readonlySession,
          variant: 'card',
          onChangeModel: vi.fn(),
          onChangeThoughtLevel: vi.fn(),
          onChangePermissionMode: vi.fn(),
        }),
      ),
    );
    expect(readonlyHtml).not.toContain('acp-thought-level-select');
    expect(readonlyHtml).toContain('data-testid="acp-thought-level-readonly"');
    expect(readonlyHtml).toContain('High');
  });

  it('keeps zh-CN and en-US thought-level i18n copy concise and free of internal jargon', () => {
    const zh = getDictionary('zh-CN');
    const en = getDictionary('en-US');
    for (const text of [
      zh.acpSession.thoughtLevelLabel,
      zh.acpSession.thoughtLevelSelectAria,
      zh.acpSession.thoughtLevelFixedTitle,
      zh.toasts.acpSessionThoughtLevelUnsupported,
      en.acpSession.thoughtLevelLabel,
      en.acpSession.thoughtLevelSelectAria,
      en.acpSession.thoughtLevelFixedTitle,
      en.toasts.acpSessionThoughtLevelUnsupported,
    ]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/thought_level|reasoning_effort|configOptions|JSON-RPC|ACP/i);
    }
  });
});
