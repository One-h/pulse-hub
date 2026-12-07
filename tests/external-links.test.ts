import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  isSafeExternalUrl,
  openExternalUrl,
  sanitizeExternalUrl,
} from '../src/canvas-runtime/externalLinks';
import { SafeMarkdownView } from '../src/components/MarkdownContent';
import { I18nProvider } from '../src/i18n';

describe('L1: External Links Validation & Bridge (Issue #176)', () => {
  it('allows valid http, https, and mailto URLs and normalizes them', () => {
    expect(sanitizeExternalUrl('https://github.com/One-h/pulse-hub/issues/176')).toBe(
      'https://github.com/One-h/pulse-hub/issues/176',
    );
    expect(sanitizeExternalUrl('http://127.0.0.1:4820/docs?tab=api#links')).toBe(
      'http://127.0.0.1:4820/docs?tab=api#links',
    );
    expect(sanitizeExternalUrl('  HTTPS://Example.COM/Path?a=1  ')).toBe(
      'https://example.com/Path?a=1',
    );
    expect(sanitizeExternalUrl('mailto:support@example.com?subject=Pulse%20Hub')).toBe(
      'mailto:support@example.com?subject=Pulse%20Hub',
    );
    expect(isSafeExternalUrl('https://example.com')).toBe(true);
    expect(isSafeExternalUrl('http://localhost:5173')).toBe(true);
    expect(isSafeExternalUrl('mailto:dev@example.com')).toBe(true);
  });

  it('rejects disallowed schemes, malformed URLs, control chars, and overly long URLs', () => {
    const blocked = [
      '',
      '   ',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'java\tscript:alert(1)',
      'file:///etc/passwd',
      'file://localhost/etc/hosts',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://example.com/archive.zip',
      'blob:https://example.com/uuid',
      'about:blank',
      'tauri://localhost/index.html',
      'not a url',
      '/relative/path',
      '//example.com/protocol-relative',
      'https://',
      'http:///missing-host',
      'http:example.com',
      'mailto:',
      'mailto:   ',
      'mailto:?subject=missing-recipient',
      'https://example.com\nopen',
      'https://example.com\r\n',
      'ht\ttps://example.com',
      'https://example.com/\u0000null',
      'https://example.com/\u001fctrl',
      'https://example.com/\u007fdel',
      `https://example.com/${'a'.repeat(9000)}`,
    ];

    for (const raw of blocked) {
      expect(sanitizeExternalUrl(raw), `must reject ${JSON.stringify(raw)}`).toBeNull();
      expect(isSafeExternalUrl(raw), `must reject ${JSON.stringify(raw)}`).toBe(false);
    }
  });

  it('invokes Rust open_external_url in Tauri desktop runtime without calling window.open', async () => {
    const invokeCommand = vi.fn().mockResolvedValue(undefined);
    const windowOpen = vi.fn();

    const ok = await openExternalUrl('  HTTPS://GitHub.com/One-h/pulse-hub/issues/176  ', {
      isTauri: () => true,
      invokeCommand,
      windowOpen,
    });

    expect(ok).toBe(true);
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(invokeCommand).toHaveBeenCalledWith('open_external_url', {
      url: 'https://github.com/One-h/pulse-hub/issues/176',
    });
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('blocks unsafe protocols in Tauri runtime without invoking Rust command', async () => {
    const invokeCommand = vi.fn().mockResolvedValue(undefined);
    const windowOpen = vi.fn();

    for (const unsafe of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<h1>x</h1>',
      'https://example.com\n',
      '   ',
    ]) {
      const ok = await openExternalUrl(unsafe, {
        isTauri: () => true,
        invokeCommand,
        windowOpen,
      });
      expect(ok).toBe(false);
    }

    expect(invokeCommand).not.toHaveBeenCalled();
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('returns false gracefully when Tauri invoke rejects', async () => {
    const invokeCommand = vi.fn().mockRejectedValue(new Error('launcher unavailable'));
    const ok = await openExternalUrl('https://github.com/One-h/pulse-hub', {
      isTauri: () => true,
      invokeCommand,
    });
    expect(ok).toBe(false);
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });

  it('falls back to window.open with noopener,noreferrer in browser preview mode', async () => {
    const invokeCommand = vi.fn();
    const windowOpen = vi.fn().mockReturnValue({});

    const ok = await openExternalUrl('https://github.com/One-h/pulse-hub/releases/latest', {
      isTauri: () => false,
      invokeCommand,
      windowOpen,
    });

    expect(ok).toBe(true);
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith(
      'https://github.com/One-h/pulse-hub/releases/latest',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('blocks unsafe URLs in browser preview mode without calling window.open', async () => {
    const windowOpen = vi.fn();
    expect(
      await openExternalUrl('javascript:alert(1)', {
        isTauri: () => false,
        windowOpen,
      }),
    ).toBe(false);
    expect(
      await openExternalUrl('file:///Users/test/secret.txt', {
        isTauri: () => false,
        windowOpen,
      }),
    ).toBe(false);
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('renders safe external links with target, rel, href, and data-testid across acp and schema variants', () => {
    const sample =
      'Docs: [Pulse Hub](https://github.com/One-h/pulse-hub) | Local: http://127.0.0.1:4820/docs | Bad: [XSS](javascript:alert(1)) [File](file:///etc/passwd)';

    for (const variant of ['acp', 'schema'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(SafeMarkdownView, { content: sample, variant }),
        ),
      );
      expect(html).toContain('data-testid="md-external-link"');
      expect(html).toContain('href="https://github.com/One-h/pulse-hub"');
      expect(html).toContain('href="http://127.0.0.1:4820/docs"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).not.toContain('javascript:');
      expect(html).not.toContain('file:///etc/passwd');
      expect(html).toContain(variant === 'acp' ? 'ph-md-blocked-link' : 'schema-md-blocked-link');
    }
  });
});
