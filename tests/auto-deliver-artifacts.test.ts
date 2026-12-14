import { describe, expect, it } from 'vitest';
import {
  buildAcpSessionCardPrompt,
  buildDefaultAcpContextPrompt,
  stripInjectedAcpPromptContext,
} from '@features/agent/model/agentConfig';
import {
  buildAcpListSnapshot,
  buildAcpReadSnapshot,
  createInitialAcpRuntimeState,
} from '@features/agent/timeline/model/acp-timeline/hydration';
import {
  applyPreviewConfigPatch,
  buildPreviewSessionCardRecord,
  hydratePreviewSessionDefaults,
} from '@platform/preview/acpPreviewRuntime';
import { getDictionary } from '@shared/i18n';
import {
  loadPreviewDesktopSettings,
  savePreviewDesktopSettings,
} from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';

describe('Issue #212: Auto-Deliver Canvas Artifacts Toggle (Tier 1)', () => {
  it('defaults DesktopSettings.autoDeliverCanvasArtifacts to false and migrates legacy preview JSON', () => {
    expect(DEFAULT_DESKTOP_SETTINGS.autoDeliverCanvasArtifacts).toBe(false);

    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    try {
      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ alwaysOnTop: true, activeCanvasId: 'default' }),
      );
      const migrated = loadPreviewDesktopSettings();
      expect(migrated.autoDeliverCanvasArtifacts).toBe(false);

      savePreviewDesktopSettings({ ...migrated, autoDeliverCanvasArtifacts: true });
      const reloaded = loadPreviewDesktopSettings();
      expect(reloaded.autoDeliverCanvasArtifacts).toBe(true);
    } finally {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });

  it('injects auto-deliver guidance only when enabled and strips cleanly on timeline read', () => {
    const offCtx = buildDefaultAcpContextPrompt({
      activeCanvasId: 'dev',
      canvasId: 'dev',
      sessionId: 'acp-off',
      autoDeliverArtifacts: false,
    });
    expect(offCtx.split('\n').length).toBeLessThanOrEqual(3);
    expect(offCtx).not.toContain('Auto-Deliver Canvas Artifacts');

    const onWire = buildAcpSessionCardPrompt('Investigate memory spike', {
      activeCanvasId: 'dev',
      canvasId: 'dev',
      sessionId: 'acp-on',
      systemPrompt: 'Focus on perf.',
      autoDeliverArtifacts: true,
    });
    expect(onWire).toContain('Auto-Deliver Canvas Artifacts: ENABLED');
    expect(onWire).toContain('sourceSessionId: "acp-on"');
    expect(onWire).toContain('canvas_deliver');
    expect(onWire).toContain('canvas_graph_patch');
    expect(onWire).toContain('timeline');
    expect(onWire).toContain('bar_chart');
    expect(onWire).toContain('media_compare');
    expect(onWire).toContain('reply directly in text');
    expect(stripInjectedAcpPromptContext(onWire)).toBe('Investigate memory spike');
  });

  it('persists and exposes autoDeliverArtifacts across preview records, config patches, and MCP snapshots', () => {
    const rec = buildPreviewSessionCardRecord({
      targetCanvasId: 'default',
      title: 'Claude · repo',
      effectiveEngine: 'claude',
      matchedAgent: undefined,
      cwd: '/tmp/repo',
      systemPrompt: null,
      parentSessionId: null,
      initialPermissionMode: 'ask',
      initialAutoDeliverArtifacts: true,
      slot: { x: 60, y: 80, w: 360, h: 440, zIndex: 1 },
    });
    expect(rec.autoDeliverArtifacts).toBe(true);

    const toggledOff = applyPreviewConfigPatch(
      { ...rec, sessionId: 'acp-off-copy' },
      rec.engine,
      rec.cwd,
      rec.title,
      (rec.updatedAt ?? 0) + 1000,
      false,
    );
    expect(toggledOff.autoDeliverArtifacts).toBe(false);

    const legacyHydrated = hydratePreviewSessionDefaults([
      { ...rec, autoDeliverArtifacts: undefined },
    ]);
    expect(legacyHydrated[0].autoDeliverArtifacts).toBe(false);

    const list = buildAcpListSnapshot({
      sessions: [rec, toggledOff],
      runtimeById: {
        [rec.sessionId]: createInitialAcpRuntimeState('idle'),
        [toggledOff.sessionId]: createInitialAcpRuntimeState('idle'),
      },
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      activeCanvasId: 'default',
    });
    expect(list.sessions.find((s) => s.sessionId === toggledOff.sessionId)?.autoDeliverArtifacts).toBe(
      false,
    );
    expect(list.sessions.find((s) => s.sessionId === rec.sessionId)?.autoDeliverArtifacts).toBe(
      true,
    );

    const readOn = buildAcpReadSnapshot({
      session: rec,
      runtime: createInitialAcpRuntimeState('idle'),
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      activeCanvasId: 'default',
    });
    expect(readOn.autoDeliverArtifacts).toBe(true);
  });

  it('keeps default non-developer zh-CN and en-US copy free of internal jargon', () => {
    const forbiddenJargon = [
      'MCP',
      'ACP',
      'Living Graph',
      'canvas_deliver',
      'canvas_graph_patch',
      'DesktopSettings',
      'autoDeliverCanvasArtifacts',
      'autoDeliverArtifacts',
    ];

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const dict = getDictionary(locale);
      const userFacingStrings = [
        dict.agentTab.autoDeliverTitle,
        dict.agentTab.autoDeliverOnPill,
        dict.agentTab.autoDeliverOffPill,
        dict.agentTab.autoDeliverDesc,
        dict.agentTab.autoDeliverTip,
        dict.agentTab.autoDeliverAria,
        dict.acpSession.autoDeliverShortLabel,
        dict.acpSession.autoDeliverFullLabel,
        dict.acpSession.autoDeliverOnBadge,
        dict.acpSession.autoDeliverOffBadge,
        dict.acpSession.autoDeliverOnTitle,
        dict.acpSession.autoDeliverOffTitle,
        dict.acpSession.autoDeliverAria,
        dict.acpSession.autoDeliverFormLabel,
      ];

      for (const text of userFacingStrings) {
        expect(text.trim().length).toBeGreaterThan(0);
        for (const term of forbiddenJargon) {
          expect(text, `default ${locale} copy "${text}" must not contain "${term}"`).not.toContain(
            term,
          );
        }
      }

      // Developer mode variants should expose technical keys for troubleshooting
      expect(dict.agentTab.autoDeliverTitleDev).toContain('autoDeliverCanvasArtifacts');
      expect(dict.agentTab.autoDeliverDevTip).toContain('canvas_deliver');
      expect(dict.agentTab.autoDeliverDevTip).toContain('canvas_graph_patch');
    }
  });
});
