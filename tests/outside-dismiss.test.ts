import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_SETTINGS } from '../src/canvas-runtime/notificationRules';
import { HitlTray } from '../src/components/HitlTray';
import { NotificationCenterDrawer } from '../src/components/NotificationCenterDrawer';
import { EMPTY_HITL_SNAPSHOT } from '../src/components/hitlHelpers';
import {
  DEFAULT_OUTSIDE_DISMISS_IGNORE_SELECTORS,
  resolveTargetElement,
  shouldDismissOnEscapeKey,
  shouldDismissOnOutsideTarget,
  type ClosestCapableElement,
  type ContainsCapableContainer,
} from '@shared/hooks/useOutsideDismiss';
import { I18nProvider } from '@shared/i18n';

function createMockElement(matchedSelectors: readonly string[] = []): ClosestCapableElement & EventTarget {
  return {
    closest(selector: string) {
      return matchedSelectors.includes(selector) ? this : null;
    },
  } as unknown as ClosestCapableElement & EventTarget;
}

function createMockPanel(containedNodes: readonly unknown[] = []): ContainsCapableContainer {
  const set = new Set(containedNodes);
  return {
    contains(node: unknown) {
      return set.has(node);
    },
  };
}

describe('Issue #170: useOutsideDismiss decision logic & drawer SSR safety', () => {
  it('resolves closest-capable elements directly or via parentElement (e.g. Text nodes)', () => {
    const directEl = createMockElement(['.canvas-card']);
    expect(resolveTargetElement(directEl)).toBe(directEl);

    const textNodeLike = { parentElement: directEl } as unknown as EventTarget;
    expect(resolveTargetElement(textNodeLike)).toBe(directEl);

    expect(resolveTargetElement(null)).toBeNull();
    expect(resolveTargetElement({} as EventTarget)).toBeNull();
  });

  it('never dismisses when panel or target is missing or target is inside the panel', () => {
    const insideButton = createMockElement();
    const panel = createMockPanel([insideButton]);

    expect(shouldDismissOnOutsideTarget(insideButton, null)).toBe(false);
    expect(shouldDismissOnOutsideTarget(null, panel)).toBe(false);
    expect(shouldDismissOnOutsideTarget(insideButton, panel)).toBe(false);
  });

  it('exempts higher-layer modal backdrops, interactive toasts, and configured HUD triggers', () => {
    const panel = createMockPanel();
    const ignoreSelectors = [
      '[data-testid="hud-notifications-trigger"]',
      '[data-testid="hud-hitl-trigger"]',
    ];

    expect(DEFAULT_OUTSIDE_DISMISS_IGNORE_SELECTORS).toContain('.modal-backdrop');
    expect(DEFAULT_OUTSIDE_DISMISS_IGNORE_SELECTORS).toContain('.hud-toast');

    // Inside higher-layer modal backdrop (e.g. ConfirmModal / SettingsModal)
    const modalBtn = createMockElement(['.modal-backdrop']);
    expect(shouldDismissOnOutsideTarget(modalBtn, panel, ignoreSelectors)).toBe(false);

    // Inside interactive error toast
    const toastBtn = createMockElement(['.hud-toast']);
    expect(shouldDismissOnOutsideTarget(toastBtn, panel, ignoreSelectors)).toBe(false);

    // Clicking own or sibling HUD trigger (including nested text node inside trigger span)
    const notifTriggerSpan = createMockElement(['[data-testid="hud-notifications-trigger"]']);
    const hitlTriggerText = {
      parentElement: createMockElement(['[data-testid="hud-hitl-trigger"]']),
    } as unknown as EventTarget;
    expect(shouldDismissOnOutsideTarget(notifTriggerSpan, panel, ignoreSelectors)).toBe(false);
    expect(shouldDismissOnOutsideTarget(hitlTriggerText, panel, ignoreSelectors)).toBe(false);
  });

  it('dismisses when clicking outside areas (canvas blank space, widget card, ACP card, bottom dock)', () => {
    const panel = createMockPanel();
    const ignoreSelectors = [
      '[data-testid="hud-notifications-trigger"]',
      '[data-testid="hud-hitl-trigger"]',
    ];

    const canvasBlank = createMockElement(['.hybrid-canvas-root']);
    const widgetCardAction = createMockElement(['.widget-frame', '.widget-bar-actions']);
    const acpCardBody = createMockElement(['.acp-session-card', '.acp-session-body']);
    const bottomDockBtn = createMockElement(['.bottom-dock']);
    const acpDrawer = createMockElement(['.acp-drawer']);

    expect(shouldDismissOnOutsideTarget(canvasBlank, panel, ignoreSelectors)).toBe(true);
    expect(shouldDismissOnOutsideTarget(widgetCardAction, panel, ignoreSelectors)).toBe(true);
    expect(shouldDismissOnOutsideTarget(acpCardBody, panel, ignoreSelectors)).toBe(true);
    expect(shouldDismissOnOutsideTarget(bottomDockBtn, panel, ignoreSelectors)).toBe(true);
    expect(shouldDismissOnOutsideTarget(acpDrawer, panel, ignoreSelectors)).toBe(true);
  });

  it('handles Escape key dismissal only when no modal backdrop is open and IME is not composing', () => {
    expect(shouldDismissOnEscapeKey({ key: 'Escape' }, false)).toBe(true);
    expect(shouldDismissOnEscapeKey({ key: 'Escape' }, true)).toBe(false);
    expect(shouldDismissOnEscapeKey({ key: 'Escape', isComposing: true }, false)).toBe(false);
    expect(shouldDismissOnEscapeKey({ key: 'Enter' }, false)).toBe(false);
    expect(shouldDismissOnEscapeKey({ key: 'a' }, false)).toBe(false);
  });

  it('renders NotificationCenterDrawer and HitlTray safely in SSR without browser globals', () => {
    const notifClosed = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(NotificationCenterDrawer, {
          open: false,
          settings: DEFAULT_NOTIFICATION_SETTINGS,
          history: [],
          acpRoutingHistory: [],
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(notifClosed).toBe('');

    const notifOpen = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(NotificationCenterDrawer, {
          open: true,
          settings: DEFAULT_NOTIFICATION_SETTINGS,
          history: [],
          acpRoutingHistory: [],
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(notifOpen).toContain('data-testid="notification-center-drawer"');

    const hitlClosed = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HitlTray, {
          open: false,
          snapshot: EMPTY_HITL_SNAPSHOT,
          busyId: null,
          onSubmitAsk: vi.fn(),
          onDismissPresent: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(hitlClosed).toBe('');

    const hitlOpen = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: EMPTY_HITL_SNAPSHOT,
          busyId: null,
          onSubmitAsk: vi.fn(),
          onDismissPresent: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(hitlOpen).toContain('data-testid="hitl-tray"');
    expect(hitlOpen).toContain('data-testid="hitl-tray-close-btn"');
  });
});
