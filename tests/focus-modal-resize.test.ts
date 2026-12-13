import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AcpSessionRuntimeState } from '../src/canvas-runtime/acpSessionTimeline';
import { AcpFocusModal } from '../src/components/AcpFocusModal';
import { ArtifactFocusModal } from '../src/components/ArtifactFocusModal';
import type { AcpSessionCardRecord } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import {
  clampFocusModalSize,
  computeResizedFocusModalSize,
  FOCUS_MODAL_MIN_CONSTRAINTS,
  FOCUS_MODAL_RESIZE_DIRECTIONS,
  FOCUS_MODAL_SIZE_STORAGE_KEYS,
  isFocusModalHeaderBlankTarget,
  loadFocusModalSizePreference,
  parseFocusModalSize,
  saveFocusModalSizePreference,
} from '@shared/hooks/useResizableFocusModal';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeSession(sessionId: string): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: '架构排查助手',
    engine: 'claude',
    cwd: '/workspace/pulse-hub',
    x: 40,
    y: 40,
    w: 420,
    h: 460,
    visible: true,
    archived: false,
    zIndex: 1,
    status: 'done',
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

function makeRuntime(): AcpSessionRuntimeState {
  return {
    status: 'done',
    lastError: null,
    items: [],
    queuedPrompts: [],
    nextSeq: 1,
  };
}

function makeArtifactBundle(): WidgetBundleDto {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.brief-322',
        name: '交付简报',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 460, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'brief-322',
          sourceSessionId: 'acp-322',
          version: 1,
          archivedAt: null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: {
      widgetId: 'com.pulsehub.artifact.brief-322',
      state: { title: '交付简报', blocks: [] },
      updatedAt: 2000,
    },
    layout: {
      canvasId: 'default',
      widgetId: 'com.pulsehub.artifact.brief-322',
      x: 120,
      y: 120,
      w: 460,
      h: 320,
      visible: true,
      zIndex: 2,
      pinned: false,
    },
  };
}

describe('L1: Focus Modal 8-Direction Resize, Persistence & Maximize Pure Logic (#322)', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        innerWidth: 1920,
        innerHeight: 1080,
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
        },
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

  it('computes centered symmetric 8-direction sizes accurately across all edges and corners', () => {
    const viewport = { width: 1920, height: 1080 };
    const startSize = { width: 900, height: 700 };

    expect(
      computeResizedFocusModalSize({
        direction: 'e',
        startSize,
        deltaX: 80,
        deltaY: 40,
        mode: 'acp-single',
        viewport,
      }),
    ).toEqual({ width: 1060, height: 700 });

    expect(
      computeResizedFocusModalSize({
        direction: 'w',
        startSize,
        deltaX: -60,
        deltaY: 40,
        mode: 'acp-single',
        viewport,
      }),
    ).toEqual({ width: 1020, height: 700 });

    expect(
      computeResizedFocusModalSize({
        direction: 's',
        startSize,
        deltaX: 50,
        deltaY: 75,
        mode: 'acp-single',
        viewport,
      }),
    ).toEqual({ width: 900, height: 850 });

    expect(
      computeResizedFocusModalSize({
        direction: 'n',
        startSize,
        deltaX: 50,
        deltaY: -45,
        mode: 'acp-single',
        viewport,
      }),
    ).toEqual({ width: 900, height: 790 });

    expect(
      computeResizedFocusModalSize({
        direction: 'se',
        startSize,
        deltaX: 120,
        deltaY: 90,
        mode: 'artifact',
        viewport,
      }),
    ).toEqual({ width: 1140, height: 880 });

    expect(
      computeResizedFocusModalSize({
        direction: 'nw',
        startSize,
        deltaX: -100,
        deltaY: -50,
        mode: 'artifact',
        viewport,
      }),
    ).toEqual({ width: 1100, height: 800 });

    expect(
      computeResizedFocusModalSize({
        direction: 'ne',
        startSize,
        deltaX: 70,
        deltaY: -60,
        mode: 'acp-split',
        viewport,
      }),
    ).toEqual({ width: 1040, height: 820 });

    expect(
      computeResizedFocusModalSize({
        direction: 'sw',
        startSize,
        deltaX: -50,
        deltaY: 80,
        mode: 'acp-split',
        viewport,
      }),
    ).toEqual({ width: 1000, height: 860 });
  });

  it('enforces per-mode minimum constraints and viewport-24px maximum bounds', () => {
    const largeViewport = { width: 1920, height: 1080 };

    // Shrink below minimum -> clamped to 560x420 for acp-single and artifact
    expect(
      computeResizedFocusModalSize({
        direction: 'se',
        startSize: { width: 840, height: 720 },
        deltaX: -400,
        deltaY: -400,
        mode: 'acp-single',
        viewport: largeViewport,
      }),
    ).toEqual({
      width: FOCUS_MODAL_MIN_CONSTRAINTS['acp-single'].minWidth,
      height: FOCUS_MODAL_MIN_CONSTRAINTS['acp-single'].minHeight,
    });

    expect(
      computeResizedFocusModalSize({
        direction: 'nw',
        startSize: { width: 1060, height: 840 },
        deltaX: 600,
        deltaY: 500,
        mode: 'artifact',
        viewport: largeViewport,
      }),
    ).toEqual({
      width: FOCUS_MODAL_MIN_CONSTRAINTS.artifact.minWidth,
      height: FOCUS_MODAL_MIN_CONSTRAINTS.artifact.minHeight,
    });

    // Shrink acp-split below 880 -> clamped to 880x420
    expect(
      computeResizedFocusModalSize({
        direction: 'w',
        startSize: { width: 1440, height: 840 },
        deltaX: 500,
        deltaY: 0,
        mode: 'acp-split',
        viewport: largeViewport,
      }),
    ).toEqual({
      width: FOCUS_MODAL_MIN_CONSTRAINTS['acp-split'].minWidth,
      height: 840,
    });

    // Expand past viewport -> clamped to (viewport - 24)
    expect(
      computeResizedFocusModalSize({
        direction: 'se',
        startSize: { width: 1440, height: 840 },
        deltaX: 800,
        deltaY: 600,
        mode: 'acp-split',
        viewport: largeViewport,
      }),
    ).toEqual({ width: 1896, height: 1056 });

    // Narrow viewport below split minimum -> viewport max wins so modal never overflows
    expect(
      clampFocusModalSize({ width: 1200, height: 800 }, 'acp-split', { width: 760, height: 500 }),
    ).toEqual({ width: 736, height: 476 });
  });

  it('persists acp-single, acp-split, and artifact preferences independently and recovers from corrupt storage', () => {
    saveFocusModalSizePreference('acp-single', { width: 1020, height: 780 });
    saveFocusModalSizePreference('acp-split', { width: 1680, height: 940 });
    saveFocusModalSizePreference('artifact', { width: 1320, height: 900 });

    const viewport = { width: 1920, height: 1080 };
    expect(loadFocusModalSizePreference('acp-single', viewport)).toEqual({
      width: 1020,
      height: 780,
    });
    expect(loadFocusModalSizePreference('acp-split', viewport)).toEqual({
      width: 1680,
      height: 940,
    });
    expect(loadFocusModalSizePreference('artifact', viewport)).toEqual({
      width: 1320,
      height: 900,
    });

    // Shrinking viewport clamps loaded size safely without mutating saved preference
    expect(loadFocusModalSizePreference('acp-split', { width: 1280, height: 720 })).toEqual({
      width: 1256,
      height: 696,
    });
    expect(loadFocusModalSizePreference('acp-split', viewport)).toEqual({
      width: 1680,
      height: 940,
    });

    // Corrupt values fall back cleanly to null
    const badValues = [
      'not-json',
      '{}',
      '[]',
      JSON.stringify({ width: '1000', height: 600 }),
      JSON.stringify({ width: -200, height: 600 }),
      JSON.stringify({ width: 0, height: 600 }),
      JSON.stringify({ width: null, height: 600 }),
    ];
    for (const bad of badValues) {
      expect(parseFocusModalSize(bad)).toBeNull();
      window.localStorage.setItem(FOCUS_MODAL_SIZE_STORAGE_KEYS.artifact, bad);
      expect(loadFocusModalSizePreference('artifact', viewport)).toBeNull();
    }

    // Other modes remain untouched
    expect(loadFocusModalSizePreference('acp-single', viewport)).toEqual({
      width: 1020,
      height: 780,
    });
  });

  it('guards header double-click blank detection against interactive controls and title editing', () => {
    const makeEl = (matchedSelector: string | null) =>
      ({
        closest: (selector: string) => {
          if (!matchedSelector) return null;
          return selector
            .split(',')
            .map((s) => s.trim())
            .includes(matchedSelector)
            ? {}
            : null;
        },
      }) as unknown as EventTarget;

    expect(isFocusModalHeaderBlankTarget(makeEl(null))).toBe(true);
    expect(isFocusModalHeaderBlankTarget(makeEl('button'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('a'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('input'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('.acp-title-wrap'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('.acp-title-edit-wrap'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('.artifact-focus-title'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(makeEl('code'))).toBe(false);
    expect(isFocusModalHeaderBlankTarget(null)).toBe(false);
  });

  it('renders 8 resize handles and maximize/restore controls in AcpFocusModal and ArtifactFocusModal with clean bilingual copy', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const acpHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(AcpFocusModal, {
            session: makeSession('acp-322'),
            runtime: makeRuntime(),
            bundles: [makeArtifactBundle()],
            tokens: THEMES.obsidian,
            onClose: () => {},
            onSendPrompt: () => {},
            onCancelTurn: () => {},
            onRespondPermission: () => {},
            onRemoveQueuedPrompt: () => {},
          }),
        ),
      );

      expect(acpHtml).toContain('data-testid="acp-focus-maximize-btn"');
      for (const dir of FOCUS_MODAL_RESIZE_DIRECTIONS) {
        expect(acpHtml).toContain(`data-testid="focus-modal-resize-handle-${dir}"`);
      }

      const artifactHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(ArtifactFocusModal, {
            bundle: makeArtifactBundle(),
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            lastActionOutcome: null,
            onClose: () => {},
            onSandboxStateUpdate: () => {},
            onTriggerActionById: () => ({ ok: true }),
          }),
        ),
      );

      expect(artifactHtml).toContain('data-testid="artifact-focus-maximize-btn"');
      for (const dir of FOCUS_MODAL_RESIZE_DIRECTIONS) {
        expect(artifactHtml).toContain(`data-testid="focus-modal-resize-handle-${dir}"`);
      }

      if (locale === 'en-US') {
        expect(acpHtml).toContain('Fill window');
        expect(artifactHtml).toContain('Fill window');
      } else {
        expect(acpHtml).toContain('铺满窗口');
        expect(artifactHtml).toContain('铺满窗口');
      }

      // Non-developer mode zero internal jargon check
      expect(acpHtml).not.toContain('localStorage');
      expect(artifactHtml).not.toContain('localStorage');
      expect(acpHtml).not.toContain('iframe sandbox');
      expect(artifactHtml).not.toContain('iframe sandbox');
    }
  });
});
