import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ConfirmModal,
  resolveConfirmModalKeyAction,
} from '@shared/ui/ConfirmModal';
import { getDictionary, I18nProvider } from '@shared/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

const BANNED_DEFAULT_JARGON = [
  'canvas-worker',
  'html-sandbox',
  'iframe sandbox',
  '--ph-',
  'CSS Variables',
  'postMessage',
  '0 FPS',
  'http_poll',
  'local_command',
  'com.pulsehub.',
  'AES-256-GCM',
  'SQLite',
  'ACP',
  'MCP',
];

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Issue #133: Reusable ConfirmModal & Native Dialog Removal', () => {
  it('resolves Escape and Enter keyboard actions cleanly and respects busy/cancel focus states', () => {
    expect(resolveConfirmModalKeyAction({ key: 'Escape' }, { busy: false })).toBe('cancel');
    expect(resolveConfirmModalKeyAction({ key: 'Enter' }, { busy: false })).toBe('confirm');
    expect(
      resolveConfirmModalKeyAction({ key: 'Enter' }, { busy: false, cancelFocused: true }),
    ).toBe('cancel');

    // Ignore modified Enter, composing IME, repeated keys, or busy state
    expect(resolveConfirmModalKeyAction({ key: 'Enter', metaKey: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter', ctrlKey: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter', altKey: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter', shiftKey: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter', isComposing: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter', repeat: true }, { busy: false })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Escape' }, { busy: true })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'Enter' }, { busy: true })).toBeNull();
    expect(resolveConfirmModalKeyAction({ key: 'a' }, { busy: false })).toBeNull();
  });

  it('renders nothing when dialog is null and renders accessible zh-CN / en-US markup when open', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'zh-CN', resolvedLocale: 'zh-CN', onChangeLocalePreference: vi.fn() },
        React.createElement(ConfirmModal, {
          dialog: null,
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(emptyHtml).toBe('');

    const zhDict = getDictionary('zh-CN');
    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'zh-CN', resolvedLocale: 'zh-CN', onChangeLocalePreference: vi.fn() },
        React.createElement(ConfirmModal, {
          dialog: {
            title: zhDict.confirmModal.deleteCanvasTitle,
            message: zhDict.confirmModal.deleteCanvasMessage('研发监控'),
            detail: zhDict.confirmModal.deleteCanvasDetail,
            confirmLabel: zhDict.confirmModal.deleteCanvasConfirmBtn,
            busyLabel: zhDict.confirmModal.deleting,
            tone: 'danger',
          },
          busy: false,
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(zhHtml).toContain('role="alertdialog"');
    expect(zhHtml).toContain('aria-modal="true"');
    expect(zhHtml).toContain('confirm-modal-backdrop');
    expect(zhHtml).toContain('confirm-modal-danger-btn');
    expect(zhHtml).toContain('删除画布');
    expect(zhHtml).toContain('确认删除画布「研发监控」？');
    expect(zhHtml).toContain('Esc 取消');
    expect(zhHtml).toContain('Enter 确认');
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(zhHtml).not.toContain(term);
    }

    const enDict = getDictionary('en-US');
    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'en-US', resolvedLocale: 'en-US', onChangeLocalePreference: vi.fn() },
        React.createElement(ConfirmModal, {
          dialog: {
            title: enDict.confirmModal.deleteWidgetTitle,
            message: enDict.confirmModal.deleteWidgetMessage('CPU Pulse Radar'),
            detail: enDict.confirmModal.deleteWidgetDetail,
            confirmLabel: enDict.confirmModal.deleteWidgetConfirmBtn,
            busyLabel: enDict.confirmModal.deleting,
            tone: 'danger',
          },
          busy: true,
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(enHtml).toContain('Delete Widget');
    expect(enHtml).toContain('CPU Pulse Radar');
    expect(enHtml).toContain('Deleting…');
    expect(enHtml).toContain('disabled=""');
    expect(enHtml).not.toMatch(CJK_RE);
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(enHtml).not.toContain(term);
    }

    // Default tone uses primary-btn
    const defaultToneHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'en-US', resolvedLocale: 'en-US', onChangeLocalePreference: vi.fn() },
        React.createElement(ConfirmModal, {
          dialog: {
            title: 'Confirm',
            message: 'Proceed with operation?',
            tone: 'default',
          },
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(defaultToneHtml).toContain('class="primary-btn"');
    expect(defaultToneHtml).not.toContain('confirm-modal-danger-btn');
  });

  it('contains zero window.confirm / window.alert / window.prompt calls across src/', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const files = walkFiles(srcDir);
    const nativeDialogPattern = /\b(window|globalThis|self)\.(confirm|alert|prompt)\s*\(/;
    const violations: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (nativeDialogPattern.test(content)) {
        violations.push(path.relative(process.cwd(), file));
      }
    }

    expect(violations).toEqual([]);
  });

  it('keeps confirm modal styles isolated in src/shared/ui/confirm-modal.css without polluting src/app/styles.css', () => {
    const rootCss = fs.readFileSync(path.resolve(process.cwd(), 'src/app/styles.css'), 'utf8');
    const modalCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/shared/ui/confirm-modal.css'),
      'utf8',
    );
    expect(rootCss).not.toContain('confirm-modal');
    expect(modalCss).toContain('.confirm-modal-backdrop');
    expect(modalCss).toContain('z-index: 220');
    expect(modalCss).toContain('var(--ph-danger)');
    expect(modalCss).toContain('prefers-reduced-motion');
  });
});
