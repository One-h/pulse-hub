import { describe, expect, it, vi } from 'vitest';
import {
  blurStaleEditableFocus,
  hasOpenPopupOrModal,
  OPEN_POPUP_OR_MODAL_SELECTOR,
  resolveCanvasShortcut,
  type EditableTargetLike,
} from '../src/features/canvas/engine/canvasInteraction';
import {
  isCanvasAcpEditableControl,
  shouldBlurCanvasAcpControlOnEscape,
} from '../src/features/agent/session/model/acpShortcuts';
import {
  isFitToViewShortcut,
  shouldTriggerCanvasSwitchShortcut,
} from '../src/features/canvas/engine/canvasShortcuts';
import { registerAgentCardKinds } from '../src/features/agent';

registerAgentCardKinds();

function createMockElement(opts: {
  tagName: string;
  isContentEditable?: boolean;
  ancestors?: string[];
  children?: unknown[];
}) {
  const blur = vi.fn();
  const ancestors = opts.ancestors ?? [];
  const children = new Set(opts.children ?? []);
  const el = {
    tagName: opts.tagName,
    isContentEditable: opts.isContentEditable ?? false,
    getAttribute: (name: string) =>
      name === 'contenteditable' && opts.isContentEditable ? 'true' : null,
    closest: (selector: string) => {
      const tokens = selector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return tokens.some((token) => ancestors.includes(token)) ? {} : null;
    },
    contains: (node: unknown) => node === el || children.has(node),
    blur,
  };
  return el;
}

describe('L1: ACP Focus Blur & Canvas Global Shortcut Guard (Issue #252)', () => {
  it('blurs stale editable focus on outside pointerdown while preserving clicks inside active control', () => {
    const childSpan = { tagName: 'SPAN' };
    const textarea = createMockElement({ tagName: 'TEXTAREA', ancestors: ['.acp-session-card'] });
    const select = createMockElement({ tagName: 'SELECT', ancestors: ['.acp-session-card'] });
    const input = createMockElement({ tagName: 'INPUT' });
    const contentEditable = createMockElement({
      tagName: 'DIV',
      isContentEditable: true,
      children: [childSpan],
    });
    const plainDiv = createMockElement({ tagName: 'DIV' });
    const canvasRoot = createMockElement({ tagName: 'DIV' });
    const cardHeader = createMockElement({ tagName: 'DIV' });

    // Outside targets blur textarea / select / input / contenteditable
    expect(blurStaleEditableFocus(canvasRoot as unknown as EventTarget, textarea)).toBe(true);
    expect(textarea.blur).toHaveBeenCalledTimes(1);

    expect(blurStaleEditableFocus(cardHeader as unknown as EventTarget, select)).toBe(true);
    expect(select.blur).toHaveBeenCalledTimes(1);

    expect(blurStaleEditableFocus(canvasRoot as unknown as EventTarget, input)).toBe(true);
    expect(input.blur).toHaveBeenCalledTimes(1);

    expect(blurStaleEditableFocus(canvasRoot as unknown as EventTarget, contentEditable)).toBe(
      true,
    );
    expect(contentEditable.blur).toHaveBeenCalledTimes(1);

    // Clicking inside the active editable control itself or its descendant does NOT blur
    expect(blurStaleEditableFocus(textarea as unknown as EventTarget, textarea)).toBe(false);
    expect(textarea.blur).toHaveBeenCalledTimes(1);

    expect(blurStaleEditableFocus(childSpan as unknown as EventTarget, contentEditable)).toBe(
      false,
    );
    expect(contentEditable.blur).toHaveBeenCalledTimes(1);

    // Non-editable activeElement is ignored
    expect(blurStaleEditableFocus(canvasRoot as unknown as EventTarget, plainDiv)).toBe(false);
    expect(plainDiv.blur).not.toHaveBeenCalled();
    expect(blurStaleEditableFocus(canvasRoot as unknown as EventTarget, null)).toBe(false);
  });

  it('identifies canvas ACP textarea/select controls while excluding modals, drawers, and non-ACP inputs', () => {
    const canvasAcpTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-session-card'],
    });
    const canvasAcpSelect = createMockElement({
      tagName: 'SELECT',
      ancestors: ['.acp-session-card'],
    });
    const focusModalTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.modal-backdrop', '.acp-focus-modal'],
    });
    const drawerTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-drawer'],
    });
    const acpFileInput = createMockElement({
      tagName: 'INPUT',
      ancestors: ['.acp-session-card'],
    });
    const canvasRenameInput = createMockElement({
      tagName: 'INPUT',
      ancestors: ['.canvas-switcher-wrap'],
    });

    expect(isCanvasAcpEditableControl(canvasAcpTextarea)).toBe(true);
    expect(isCanvasAcpEditableControl(canvasAcpSelect)).toBe(true);
    expect(isCanvasAcpEditableControl(focusModalTextarea)).toBe(false);
    expect(isCanvasAcpEditableControl(drawerTextarea)).toBe(false);
    expect(isCanvasAcpEditableControl(acpFileInput)).toBe(false);
    expect(isCanvasAcpEditableControl(canvasRenameInput)).toBe(false);
    expect(isCanvasAcpEditableControl(null)).toBe(false);
  });

  it('blurs canvas ACP textarea/select on Escape only outside IME composition and open popups/modals', () => {
    const canvasAcpTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-session-card'],
    });
    const canvasAcpSelect = createMockElement({
      tagName: 'SELECT',
      ancestors: ['.acp-session-card'],
    });
    const focusModalTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.modal-backdrop'],
    });
    const drawerSelect = createMockElement({
      tagName: 'SELECT',
      ancestors: ['.acp-drawer'],
    });

    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape' },
        canvasAcpTextarea,
        false,
      ),
    ).toBe(true);
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape' },
        canvasAcpSelect,
        false,
      ),
    ).toBe(true);

    // IME composition must not blur
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape', isComposing: true },
        canvasAcpTextarea,
        false,
      ),
    ).toBe(false);
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape', keyCode: 229 },
        canvasAcpTextarea,
        false,
      ),
    ).toBe(false);

    // Open popup menu / dialog / modal must take precedence
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape' },
        canvasAcpTextarea,
        true,
      ),
    ).toBe(false);

    // Already prevented or modified Escape events are ignored
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape', defaultPrevented: true },
        canvasAcpTextarea,
        false,
      ),
    ).toBe(false);
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape', metaKey: true },
        canvasAcpTextarea,
        false,
      ),
    ).toBe(false);

    // Modal & drawer controls are excluded
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape' },
        focusModalTextarea,
        false,
      ),
    ).toBe(false);
    expect(
      shouldBlurCanvasAcpControlOnEscape(
        { key: 'Escape', code: 'Escape' },
        drawerSelect,
        false,
      ),
    ).toBe(false);

    // Non-Escape keys never match
    expect(
      shouldBlurCanvasAcpControlOnEscape({ key: ' ', code: 'Space' }, canvasAcpTextarea, false),
    ).toBe(false);

    // Popup/modal detector delegates cleanly to OPEN_POPUP_OR_MODAL_SELECTOR
    expect(
      hasOpenPopupOrModal({
        querySelector: (sel: string) => (sel === OPEN_POPUP_OR_MODAL_SELECTOR ? ({} as Element) : null),
      }),
    ).toBe(true);
    expect(
      hasOpenPopupOrModal({
        querySelector: () => null,
      }),
    ).toBe(false);
  });

  it('allows Cmd/Ctrl+1..9 and Cmd/Ctrl+[/] from canvas ACP textarea/select while blocking modals, IME, and non-ACP inputs', () => {
    const cmd2 = {
      key: '2',
      code: 'Digit2',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    const ctrlRightBracket = {
      key: ']',
      code: 'BracketRight',
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
    };
    const cmdLeftBracket = {
      key: '[',
      code: 'BracketLeft',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };

    const canvasAcpTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-session-card'],
    });
    const canvasAcpSelect = createMockElement({
      tagName: 'SELECT',
      ancestors: ['.acp-session-card'],
    });
    const modalInput = createMockElement({
      tagName: 'INPUT',
      ancestors: ['.modal-backdrop'],
    });
    const focusModalTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.modal-backdrop'],
    });
    const canvasRenameInput = createMockElement({
      tagName: 'INPUT',
      ancestors: ['.canvas-switcher-wrap'],
    });
    const drawerTextarea = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-drawer'],
    });
    const canvasBody = createMockElement({ tagName: 'BODY' });

    // Allowed from canvas body and canvas ACP textarea / select
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: canvasBody,
        activeElement: canvasBody,
      }),
    ).toBe(true);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: canvasAcpTextarea,
        activeElement: canvasAcpTextarea,
        hasBlockingConfirmModal: false,
        hasModalOpen: false,
      }),
    ).toBe(true);
    expect(
      shouldTriggerCanvasSwitchShortcut(ctrlRightBracket, {
        target: canvasAcpSelect,
        activeElement: canvasAcpSelect,
        hasBlockingConfirmModal: false,
        hasModalOpen: false,
      }),
    ).toBe(true);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmdLeftBracket, {
        target: canvasBody,
        activeElement: canvasAcpTextarea,
        hasBlockingConfirmModal: false,
        hasModalOpen: false,
      }),
    ).toBe(true);

    // Blocked during top-level confirm modal, modal dialog forms, and IME composition
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: canvasAcpTextarea,
        activeElement: canvasAcpTextarea,
        hasBlockingConfirmModal: true,
        hasModalOpen: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: canvasBody,
        activeElement: canvasBody,
        hasBlockingConfirmModal: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: modalInput,
        activeElement: modalInput,
        hasModalOpen: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: focusModalTextarea,
        activeElement: focusModalTextarea,
        hasModalOpen: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(
        { ...cmd2, isComposing: true },
        { target: canvasAcpTextarea, activeElement: canvasAcpTextarea },
      ),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(
        { ...cmd2, keyCode: 229 },
        { target: canvasAcpTextarea, activeElement: canvasAcpTextarea },
      ),
    ).toBe(false);

    // Blocked for non-ACP editable inputs (canvas rename, side drawer)
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: canvasRenameInput,
        activeElement: canvasRenameInput,
        hasModalOpen: false,
      }),
    ).toBe(false);
    expect(
      shouldTriggerCanvasSwitchShortcut(cmd2, {
        target: drawerTextarea,
        activeElement: drawerTextarea,
        hasModalOpen: false,
      }),
    ).toBe(false);
  });

  it('keeps single-key Space and Shift+1 guarded while typing in textarea and active once blurred', () => {
    const textarea: EditableTargetLike = createMockElement({
      tagName: 'TEXTAREA',
      ancestors: ['.acp-session-card'],
    });
    const canvasRoot: EditableTargetLike = createMockElement({ tagName: 'DIV' });

    // Space does not hijack typing in textarea, works on canvas root
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, textarea)).toBeNull();
    expect(resolveCanvasShortcut({ key: ' ', code: 'Space' }, canvasRoot)).toEqual({
      type: 'space-pan',
    });

    // Shift+1 is recognized as fit-to-view shortcut (but guarded by isEditableTarget in hook), ignores IME
    expect(
      isFitToViewShortcut({
        key: '!',
        code: 'Digit1',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(true);
    expect(
      isFitToViewShortcut({
        key: '!',
        code: 'Digit1',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
        keyCode: 229,
      }),
    ).toBe(false);
  });
});
