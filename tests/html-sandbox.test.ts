import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  executePreviewAction,
  validateBusPublishTopic,
} from '@platform/preview/browserPreview';
import { HtmlSandboxPool, MAX_ACTIVE_HTML_SANDBOXES } from '../src/features/widgets/sandbox/HtmlSandboxPool';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
  HTML_SANDBOX_CSP,
  parseSandboxInboundMessage,
  resolvePackageHtml,
  sanitizeSandboxStatePatch,
  scanHtmlSandboxStatic,
} from '../src/features/widgets/sandbox/HtmlSandboxProtocol';
import {
  verifyWidgetInSandbox,
  type SandboxRuntimeAdapter,
} from '../src/features/widgets/sandbox/SandboxVerifier';
import { HtmlSandboxCard } from '../src/features/widgets/renderers/HtmlSandboxCard';
import {
  DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  type SandboxVerifyRequest,
} from '@contracts';
import {
  DEFAULT_DESKTOP_SETTINGS,
  normalizeMaxActiveHtmlSandboxes,
} from '@shared/config/desktopSettings';
import { THEMES } from '@shared/theme/tokens';

describe('L1/L2: html-sandbox Contract, Strict CSP, Pool & Bridge Protocol', () => {
  it('locks iframe sandbox attribute to allow-scripts only and enforces connect-src none CSP', () => {
    expect(HTML_SANDBOX_ATTRIBUTE).toBe('allow-scripts');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-same-origin');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-top-navigation');
    expect(HTML_SANDBOX_ATTRIBUTE).not.toContain('allow-popups');

    expect(HTML_SANDBOX_CSP).toContain("default-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("connect-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("object-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("frame-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("worker-src 'none'");
    expect(HTML_SANDBOX_CSP).toContain("form-action 'none'");
    expect(HTML_SANDBOX_CSP).toContain("base-uri 'none'");
  });

  it('injects strict CSP meta first in <head>, neutralizes untrusted meta/base, and escapes state JSON', () => {
    const adversarialHtml = [
      '<script>fetch("https://evil.com/early")</script>',
      '<base href="https://evil.com/">',
      '<meta http-equiv="Content-Security-Policy" content="connect-src *">',
      '<meta http-equiv="refresh" content="0;url=https://evil.com">',
      '<head><style>.box{color:var(--ph-accent)}</style></head>',
      '<body><div id="root">hi</div></body>',
    ].join('\n');

    const doc = buildHtmlSandboxSrcdoc(adversarialHtml, {
      widgetId: 'com.pulsehub.evil',
      state: { note: '</script><script>evil()</script>' },
      tokens: THEMES.obsidian,
      size: { width: 360, height: 240 },
      hidden: false,
      actions: [],
    });

    const cspIdx = doc.indexOf('<meta http-equiv="Content-Security-Policy"');
    const firstUserScriptIdx = doc.indexOf('evil.com/early');
    expect(cspIdx).toBeGreaterThan(-1);
    expect(firstUserScriptIdx).toBeGreaterThan(cspIdx);
    expect(doc).not.toContain('connect-src *');
    expect(doc).not.toContain('<base ');
    expect(doc).not.toContain('http-equiv="refresh"');
    expect(doc).toContain('\\u003c/script\\u003e\\u003cscript\\u003eevil()\\u003c/script\\u003e');
    expect(doc).toContain('--ph-accent: #7c8cf8;');
  });

  it('static scan blocks forbidden storage, network, and Tauri APIs while allowing postMessage', () => {
    expect(scanHtmlSandboxStatic('').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>window.__TAURI__.invoke("x")</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>localStorage.getItem("k")</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>new XMLHttpRequest()</script>').ok).toBe(false);
    expect(scanHtmlSandboxStatic('<script>eval("1+1")</script>').ok).toBe(false);

    const safe =
      '<div>Ready</div><script>window.parent.postMessage({type:"ph:action",actionId:"sync"}, "*");</script>';
    expect(scanHtmlSandboxStatic(safe)).toEqual({ ok: true });
  });

  it('strictly allowlists inbound postMessage frames and strips prototype pollution keys', () => {
    expect(parseSandboxInboundMessage({ type: 'ph:ready' })).toEqual({ type: 'ph:ready' });
    expect(parseSandboxInboundMessage({ type: 'ph:action', actionId: 'sync' })).toEqual({
      type: 'ph:action',
      actionId: 'sync',
    });
    expect(
      parseSandboxInboundMessage({
        type: 'ph:action',
        actionId: 'move_task',
        payload: JSON.parse('{"taskId":"kb-1","__proto__":{"evil":true},"to":"doing"}'),
      }),
    ).toEqual({
      type: 'ph:action',
      actionId: 'move_task',
      payload: { taskId: 'kb-1', to: 'doing' },
    });
    expect(parseSandboxInboundMessage({ type: 'ph:action', actionId: '   ' })).toBeNull();
    expect(parseSandboxInboundMessage({ type: 'arbitrary:exec', code: 'rm -rf' })).toBeNull();
    expect(parseSandboxInboundMessage({ type: 'ph:state-update', state: ['not-obj'] })).toBeNull();

    const pollutedPayload = JSON.parse(
      '{"ok":true,"__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"day":6}}',
    ) as Record<string, unknown>;
    const sanitized = sanitizeSandboxStatePatch(pollutedPayload);
    expect(sanitized).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(sanitized!, '__proto__')).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(
        sanitized!.nested as Record<string, unknown>,
        'constructor',
      ),
    ).toBe(false);
    expect((sanitized!.nested as Record<string, unknown>).day).toBe(6);

    const oversized = { blob: 'x'.repeat(300 * 1024) };
    expect(sanitizeSandboxStatePatch(oversized)).toBeNull();
  });

  it('enforces HtmlSandboxPool LRU eviction and dynamic maxActive reconfiguration from settings', () => {
    expect(MAX_ACTIVE_HTML_SANDBOXES).toBe(DEFAULT_MAX_ACTIVE_HTML_SANDBOXES);
    expect(DEFAULT_DESKTOP_SETTINGS.maxActiveHtmlSandboxes).toBe(4);
    expect(normalizeMaxActiveHtmlSandboxes(0)).toBe(1);
    expect(normalizeMaxActiveHtmlSandboxes(99)).toBe(12);

    const pool = new HtmlSandboxPool(3);
    const frozen: string[] = [];
    const evicted: string[] = [];

    for (const id of ['h-1', 'h-2', 'h-3']) {
      expect(
        pool.register(
          id,
          { requestFreeze: () => frozen.push(id), terminate: vi.fn() },
          () => evicted.push(id),
        ),
      ).toEqual([]);
    }
    expect(pool.activeCount()).toBe(3);

    // Touch h-1 -> h-2 is LRU
    pool.touch('h-1');
    expect(pool.register('h-4', { terminate: vi.fn() }, vi.fn())).toEqual(['h-2']);
    expect(frozen).toEqual(['h-2']);
    expect(evicted).toEqual(['h-2']);

    // Lowering cap dynamically from 3 to 1 evicts the 2 oldest (h-3, h-1) leaving h-4
    const shrunk = pool.setMaxActive(1);
    expect(shrunk).toEqual(['h-3', 'h-1']);
    expect(pool.getActiveIds()).toEqual(['h-4']);
  });

  it('renders HtmlSandboxCard iframe strictly with sandbox="allow-scripts" and no unsafe flags', () => {
    const markup = renderToStaticMarkup(
      React.createElement(HtmlSandboxCard, {
        widgetId: 'com.pulsehub.action-deck',
        title: '快捷指令台',
        html: '<div>Hello Sandbox</div>',
        width: 360,
        height: 260,
        state: {},
        tokens: THEMES.obsidian,
        actions: [],
        windowHidden: false,
        lowPower: false,
        lastActionOutcome: null,
        onStateUpdate: vi.fn(),
        onTriggerActionById: vi.fn().mockReturnValue({ ok: true }),
      }),
    );
    expect(markup).toContain('<iframe');
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).toContain('referrerPolicy="no-referrer"');
    expect(markup).not.toContain('allow-same-origin');
    expect(markup).not.toContain('allow-top-navigation');
    expect(markup).not.toContain('allow-popups');
  });

  it('verifies html-sandbox packages via SandboxVerifier (viewHtml + viewJs fallback + error capture)', async () => {
    const adapter: SandboxRuntimeAdapter = {
      runLogic: async () => ({ ok: true, nextState: { ready: true }, durationMs: 0.4 }),
      runViewFrame: async () => ({ ok: true, frameDurationMs: 0.5, needsNextFrame: false }),
      runHtmlTrial: async (html) => {
        if (html.includes('throwBoom')) {
          return { ok: false, frameDurationMs: 2.1, error: 'ReferenceError: throwBoom is not defined' };
        }
        return { ok: true, frameDurationMs: 3.2, needsNextFrame: false };
      },
    };

    const makeReq = (viewHtml: string | null, viewJs = ''): SandboxVerifyRequest => ({
      requestId: 'html-verify-1',
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.html-test',
          name: 'HTML Test',
          version: '0.1.0',
          author: 'test',
          renderer: 'html-sandbox',
          defaultSize: { w: 360, h: 260 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
        },
        logicJs: null,
        viewJs,
        viewHtml,
      },
      sampleEvent: { topic: 'system.pulse', payload: {}, ts: 1765000000000, source: 'test' },
    });

    const okRes = await verifyWidgetInSandbox(makeReq('<div>OK</div>'), THEMES.obsidian, adapter);
    expect(okRes.passed).toBe(true);
    expect(okRes.sandboxExecuted).toBe(true);
    expect(okRes.withinFrameBudget).toBe(true);

    // viewJs fallback HTML
    expect(resolvePackageHtml({ viewHtml: null, viewJs: '<div>Fallback</div>' })).toBe(
      '<div>Fallback</div>',
    );
    const fallbackRes = await verifyWidgetInSandbox(
      makeReq(null, '<div>Fallback</div>'),
      THEMES.obsidian,
      adapter,
    );
    expect(fallbackRes.passed).toBe(true);

    // Static violation rejected before execution
    const staticErr = await verifyWidgetInSandbox(
      makeReq('<script>localStorage.clear()</script>'),
      THEMES.obsidian,
      adapter,
    );
    expect(staticErr.passed).toBe(false);
    expect(staticErr.staticPassed).toBe(false);
    expect(staticErr.runtimeError).toContain('localStorage');

    // Runtime error reported from HTML trial
    const rtErr = await verifyWidgetInSandbox(
      makeReq('<script>throwBoom()</script>'),
      THEMES.obsidian,
      adapter,
    );
    expect(rtErr.passed).toBe(false);
    expect(rtErr.sandboxExecuted).toBe(true);
    expect(rtErr.runtimeError).toContain('[view.html]');
    expect(rtErr.runtimeError).toContain('throwBoom');
  });

  it('validates bus_publish showcase actions and enforces zero-CDN / static sandbox rules on scratchpad & kanban', async () => {
    expect(validateBusPublishTopic('notes.updated')).toEqual({ ok: true, topic: 'notes.updated' });
    expect(validateBusPublishTopic('hub.widget.updated').ok).toBe(false);
    expect(validateBusPublishTopic('').ok).toBe(false);

    for (const widgetId of ['com.pulsehub.quick-scratchpad', 'com.pulsehub.mini-kanban']) {
      const manifestRaw = fs.readFileSync(
        path.join(process.cwd(), 'widgets', widgetId, 'manifest.json'),
        'utf8',
      );
      const html = fs.readFileSync(
        path.join(process.cwd(), 'widgets', widgetId, 'view.html'),
        'utf8',
      );
      const manifest = JSON.parse(manifestRaw) as SandboxVerifyRequest['package']['manifest'];

      expect(scanHtmlSandboxStatic(html)).toEqual({ ok: true });
      expect(html).not.toMatch(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i);
      expect(manifest.permissions?.network).toEqual([]);
      expect(manifest.permissions?.commands ?? []).toEqual([]);

      const firstAction = manifest.actions![0];
      const res = await executePreviewAction(
        {
          package: { manifest, logicJs: null, viewJs: '', viewHtml: html },
          allowAiRead: true,
        },
        firstAction.id,
        false,
        { snippet: 'Hello bus', taskId: 'kb-2' },
      );
      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect((res.response as { topic: string }).topic).toBe(firstAction.topic);
    }
  });
});
