import { Worker as NodeWorker } from 'node:worker_threads';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildHtmlSandboxSrcdoc, scanHtmlSandboxStatic } from '../src/canvas-runtime/HtmlSandboxProtocol';
import { transformLogicSource } from '../src/canvas-runtime/logicCompiler';
import { AcpTimelineView } from '../src/components/AcpTimelineView';
import { BottomDock } from '../src/components/BottomDock';
import { FramelessTitleBar } from '../src/components/FramelessTitleBar';
import { HitlTray } from '../src/components/HitlTray';
import { HudToast } from '../src/components/HudToast';
import { InfoTip } from '../src/components/ui/InfoTip';
import type { BusEvent, WidgetManifest } from '../src/generated/protocol';
import {
  getDictionary,
  I18nProvider,
  normalizeLocalePreference,
  parseResolvedLocaleTag,
  resolveCanvasDisplayName,
  resolveLocale,
  resolveWidgetActions,
  resolveWidgetConfigSchema,
  resolveWidgetDescription,
  resolveWidgetName,
  resolveWidgetNotificationPreset,
} from '../src/i18n';
import { BUILTIN_WIDGET_CATALOG, extractConfigDefaults, getBuiltinWidgetCatalog } from '../src/widgets/builtinCatalog';
import { buildSampleEventsForWidget } from '../src/widgets/previewRuntime';
import { EMPTY_HITL_SNAPSHOT } from '../src/components/hitlHelpers';
import { THEMES } from '../src/theme/tokens';

const CJK_RE = /[\u4e00-\u9fff]/;

function runWidgetLogicSteps(
  logicCode: string,
  steps: Array<{
    event: BusEvent;
    initialState?: Record<string, unknown>;
    config: Record<string, unknown>;
    locale: 'zh-CN' | 'en-US';
  }>,
): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn onEvent;'
        );
        const onEvent = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const steps = ${JSON.stringify(steps)};
        const results = [];
        let state = {};
        for (const step of steps) {
          if (step.initialState !== undefined) {
            state = step.initialState;
          }
          state = onEvent(step.event, state, step.config, { locale: step.locale });
          results.push(state);
        }
        parentPort.postMessage({ ok: true, results });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on('message', (msg: { ok: boolean; results?: Record<string, unknown>[]; error?: string }) => {
      void worker.terminate();
      if (msg.ok && msg.results) {
        resolve(msg.results);
      } else {
        reject(new Error(msg.error ?? 'worker failed'));
      }
    });
  });
}

describe('L1: Core i18n Locale Resolution, Manifest Fallbacks & HTML Bridge', () => {
  it('normalizes locale preferences and resolves system tags reliably', () => {
    expect(normalizeLocalePreference('system')).toBe('system');
    expect(normalizeLocalePreference('zh-CN')).toBe('zh-CN');
    expect(normalizeLocalePreference('en-US')).toBe('en-US');
    expect(normalizeLocalePreference('zh_TW')).toBe('zh-CN');
    expect(normalizeLocalePreference('en_GB')).toBe('en-US');
    expect(normalizeLocalePreference('unknown')).toBe('system');

    expect(parseResolvedLocaleTag('zh-CN')).toBe('zh-CN');
    expect(parseResolvedLocaleTag('zh-Hans')).toBe('zh-CN');
    expect(parseResolvedLocaleTag('zh-HK')).toBe('zh-CN');
    expect(parseResolvedLocaleTag('en')).toBe('en-US');
    expect(parseResolvedLocaleTag('en-GB')).toBe('en-US');
    expect(parseResolvedLocaleTag('fr-FR')).toBe('en-US');
    expect(parseResolvedLocaleTag(undefined)).toBe('en-US');

    expect(resolveLocale('system', { language: 'zh-CN' })).toBe('zh-CN');
    expect(resolveLocale('system', { language: 'en-US' })).toBe('en-US');
    expect(resolveLocale('zh-CN', { language: 'en-US' })).toBe('zh-CN');
    expect(resolveLocale('en-US', { language: 'zh-CN' })).toBe('en-US');

    expect(resolveCanvasDisplayName({ id: 'default', name: '默认画布' }, 'en-US')).toBe('Default Canvas');
    expect(resolveCanvasDisplayName({ id: 'default', name: 'Default Canvas' }, 'zh-CN')).toBe('默认画布');
    expect(resolveCanvasDisplayName({ id: 'custom-1', name: 'Ops Room' }, 'zh-CN')).toBe('Ops Room');
  });

  it('preserves full backward compatibility for legacy widget manifests without i18n', () => {
    const legacyManifest: WidgetManifest = {
      schemaVersion: '1.0',
      id: 'com.example.legacy',
      name: 'Legacy Monitor',
      version: '0.1.0',
      author: 'test',
      renderer: 'schema',
      defaultSize: { w: 300, h: 200 },
      topics: ['legacy.topic'],
      sources: [],
      permissions: { network: [] },
      configSchema: {
        type: 'object',
        properties: {
          intervalSec: { type: 'integer', title: 'Poll Interval', default: 10 },
        },
      },
      actions: [{ id: 'ping', label: 'Ping', type: 'bus_publish', topic: 'legacy.topic' }],
      notificationPresets: [
        {
          id: 'p1',
          name: 'Legacy Preset',
          description: 'Alert on legacy event',
          topic: 'legacy.topic',
          matchMode: 'all',
          conditions: [],
          forSec: 0,
          cooldownSec: 60,
          actions: {
            osNotification: { enabled: true, title: 'Legacy Title', body: 'Legacy Body' },
          },
        },
      ],
    };

    expect(resolveWidgetName(legacyManifest, 'zh-CN')).toBe('Legacy Monitor');
    expect(resolveWidgetDescription(legacyManifest, 'zh-CN', 'Fallback Desc')).toBe('Fallback Desc');
    expect(resolveWidgetActions(legacyManifest, 'zh-CN')[0]?.label).toBe('Ping');
    const resolvedSchema = resolveWidgetConfigSchema(legacyManifest, 'zh-CN') as {
      properties: Record<string, { title?: string }>;
    };
    expect(resolvedSchema.properties.intervalSec?.title).toBe('Poll Interval');
    expect(resolveWidgetNotificationPreset(legacyManifest, legacyManifest.notificationPresets![0], 'zh-CN').name).toBe(
      'Legacy Preset',
    );
  });

  it('injects locale attribute and ph:locale listener bridge into html-sandbox srcdoc', () => {
    const srcdocZh = buildHtmlSandboxSrcdoc('<!doctype html><html><body><div>hi</div></body></html>', {
      widgetId: 'w-test',
      state: {},
      tokens: THEMES.obsidian,
      size: { width: 320, height: 220 },
      hidden: false,
      actions: [],
      locale: 'zh-CN',
    });
    expect(srcdocZh).toContain('<html lang="zh-CN">');
    expect(srcdocZh).toContain("msg.type === 'ph:locale'");
    expect(srcdocZh).toContain('getLocale: () => currentLocale');
    expect(srcdocZh).toContain("onLocale: (fn) => subscribe('locale', fn)");

    const srcdocEn = buildHtmlSandboxSrcdoc('<!doctype html><html><body><div>hi</div></body></html>', {
      widgetId: 'w-test',
      state: {},
      tokens: THEMES.obsidian,
      size: { width: 320, height: 220 },
      hidden: false,
      actions: [],
      locale: 'en-US',
    });
    expect(srcdocEn).toContain('<html lang="en-US">');
  });

  it('renders App shell components in en-US without stray Chinese characters', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(FramelessTitleBar, {
            closeToTray: true,
            platformHint: 'MacIntel',
            onExitFrameless: () => {},
          }),
          React.createElement(BottomDock, {
            viewport: { offsetX: 0, offsetY: 0, scale: 1 },
            marqueeMode: false,
            selectedCount: 0,
            canvases: [
              { id: 'default', name: '默认画布', sortOrder: 0 },
              { id: 'focus', name: '专注雷达', sortOrder: 1 },
            ],
            activeCanvasId: 'default',
            bundles: [],
            galleryBusyId: null,
            onViewportChange: () => {},
            onToggleMarqueeMode: () => {},
            onResetViewport: () => {},
            onAutoLayout: () => {},
            onSelectCanvas: () => {},
            onCreateCanvas: () => {},
            onRenameCanvas: () => {},
            onDeleteCanvas: () => {},
            onAddWidgetToCanvas: () => {},
            onRemoveWidgetFromCanvas: () => {},
            onInstallBuiltinWidget: async () => {},
            onInstallAllBuiltinWidgets: async () => {},
          }),
          React.createElement(HitlTray, {
            open: true,
            snapshot: EMPTY_HITL_SNAPSHOT,
            busyId: null,
            onSubmitAsk: () => {},
            onDismissPresent: () => {},
            onClose: () => {},
          }),
          React.createElement(HudToast, {
            toast: {
              id: 1,
              tone: 'error',
              message: 'Failed to save rule',
              suggestion: 'Review the required fields',
              technicalDetails: 'Serde error: missing cooldownSec',
            },
            detailsExpanded: true,
            onToggleDetails: () => {},
            onDismiss: () => {},
          }),
          React.createElement(InfoTip, {
            text: 'Helpful tooltip guidance',
            label: 'More information',
          }),
          React.createElement(AcpTimelineView, {
            sessionId: 'acp-child',
            engine: 'claude',
            cwd: '/tmp/repo',
            parentSessionId: 'acp-parent',
            mode: 'card',
            runtime: {
              status: 'running',
              lastError: null,
              items: [
                {
                  id: 'u-1',
                  kind: 'user',
                  text: 'Inspect repo',
                  source: { kind: 'acp_spawn', sessionId: 'acp-parent', label: 'Planner' },
                  ts: 1,
                },
              ],
              queuedPrompts: ['Queued step'],
              queuedPromptSources: [
                { kind: 'acp_send', sessionId: 'acp-parent', label: 'Planner' },
              ],
              nextSeq: 2,
            },
            onSendPrompt: () => {},
            onCancelTurn: () => {},
            onRespondPermission: () => {},
            onRemoveQueuedPrompt: () => {},
          }),
        ),
      ),
    );
    expect(html).not.toMatch(CJK_RE);
    expect(html).toContain('Dispatched by session Planner (acp-parent)');
    const enDict = getDictionary('en-US');
    expect(enDict.agentTab.concurrencyTitle).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyTitleDev).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyPill(4)).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyDesc).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyTip).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyDevTip).not.toMatch(CJK_RE);
    expect(enDict.agentTab.concurrencyInputAria).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionTitle).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionTitleDev).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionDesc).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionTip).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionDevTip).not.toMatch(CJK_RE);
    expect(enDict.agentTab.defaultPermissionAria).not.toMatch(CJK_RE);
    for (const opt of Object.values(enDict.agentTab.defaultPermissionOptions)) {
      expect(opt.label).not.toMatch(CJK_RE);
      expect(opt.desc).not.toMatch(CJK_RE);
      expect(opt.title).not.toMatch(CJK_RE);
    }
    expect(enDict.acpSession.permissionModeLabel).not.toMatch(CJK_RE);
    expect(enDict.acpDrawer.permissionModeLabel).not.toMatch(CJK_RE);
    expect(enDict.acpDrawer.permissionApprovedNote('Edit file')).not.toMatch(CJK_RE);
    expect(enDict.acpSession.spawnedBySession('acp-parent')).not.toMatch(CJK_RE);
    for (const enEntry of getBuiltinWidgetCatalog('en-US')) {
      expect(enEntry.permissionSummary ?? '').not.toMatch(CJK_RE);
    }
  });
});

describe('L1/L2: All 19 Built-in Widgets Full Bilingual Completeness & Live Locale Switch', () => {
  it('provides localized catalog metadata, manifests, and zero Chinese characters in en-US mode', () => {
    expect(BUILTIN_WIDGET_CATALOG).toHaveLength(19);
    const zhCatalog = getBuiltinWidgetCatalog('zh-CN');
    const enCatalog = getBuiltinWidgetCatalog('en-US');

    for (let i = 0; i < BUILTIN_WIDGET_CATALOG.length; i += 1) {
      const zhEntry = zhCatalog[i]!;
      const enEntry = enCatalog[i]!;
      const manifest = enEntry.package.manifest;

      expect(manifest.i18n?.['zh-CN']).toBeTruthy();
      expect(manifest.i18n?.['en-US']).toBeTruthy();

      expect(enEntry.title).not.toMatch(CJK_RE);
      expect(enEntry.description).not.toMatch(CJK_RE);
      expect(enEntry.sourceSummary).not.toMatch(CJK_RE);
      expect(enEntry.tokenNotes).not.toMatch(CJK_RE);
      for (const h of enEntry.highlights ?? []) {
        expect(h).not.toMatch(CJK_RE);
      }

      expect(resolveWidgetName(manifest, 'en-US')).not.toMatch(CJK_RE);
      expect(resolveWidgetDescription(manifest, 'en-US') ?? '').not.toMatch(CJK_RE);
      for (const act of resolveWidgetActions(manifest, 'en-US')) {
        expect(act.label).not.toMatch(CJK_RE);
      }

      const resolvedSchema = resolveWidgetConfigSchema(manifest, 'en-US') as {
        properties?: Record<string, { title?: string; description?: string; placeholder?: string }>;
      };
      for (const prop of Object.values(resolvedSchema.properties ?? {})) {
        expect(prop.title ?? '').not.toMatch(CJK_RE);
        expect(prop.description ?? '').not.toMatch(CJK_RE);
        expect(prop.placeholder ?? '').not.toMatch(CJK_RE);
      }

      for (const rawPreset of manifest.notificationPresets ?? []) {
        const presetEn = resolveWidgetNotificationPreset(manifest, rawPreset, 'en-US');
        expect(presetEn.name).not.toMatch(CJK_RE);
        expect(presetEn.description ?? '').not.toMatch(CJK_RE);
        expect(presetEn.actions.osNotification?.title ?? '').not.toMatch(CJK_RE);
        expect(presetEn.actions.osNotification?.body ?? '').not.toMatch(CJK_RE);
      }

      expect(zhEntry.title).toBeTruthy();
      if (manifest.renderer === 'html-sandbox') {
        const html = enEntry.package.viewHtml ?? '';
        expect(scanHtmlSandboxStatic(html)).toEqual({ ok: true });
        expect(html).toContain('getLocale');
        expect(html).toContain('onLocale');
      }
    }
  });

  it(
    'executes all 18 built-in widgets in zh-CN, switches live via ui:locale to en-US, and emits zero CJK characters',
    async () => {
      const baseTs = 1_765_000_000_000;
      for (const entry of BUILTIN_WIDGET_CATALOG) {
        const logicJs = entry.package.logicJs ?? '';
        const defaults = extractConfigDefaults(entry.package.manifest.configSchema);
        const eventsZh = buildSampleEventsForWidget(entry.id, baseTs, 'zh-CN');
        const eventsEn = buildSampleEventsForWidget(entry.id, baseTs, 'en-US');
        const topic = entry.package.manifest.topics[0] ?? 'system.pulse';

        const steps = [
          ...eventsZh.map((ev, idx) => ({
            event: ev,
            ...(idx === 0 ? { initialState: {} } : {}),
            config: defaults,
            locale: 'zh-CN' as const,
          })),
          {
            event: { topic, payload: {}, ts: baseTs + 10_000, source: 'ui:locale' },
            config: defaults,
            locale: 'en-US' as const,
          },
          ...eventsEn.map((ev, idx) => ({
            event: ev,
            ...(idx === 0 ? { initialState: {} } : {}),
            config: defaults,
            locale: 'en-US' as const,
          })),
        ];

        const results = await runWidgetLogicSteps(logicJs, steps);
        const stateZh = results[eventsZh.length - 1]!;
        const switchedToEn = results[eventsZh.length]!;
        const stateEn = results[results.length - 1]!;

        expect(JSON.stringify(stateZh)).not.toContain('执行中 (Running)');
        expect(JSON.stringify(stateZh)).not.toContain('待回复 (Waiting)');

        expect(
          JSON.stringify(switchedToEn),
          `${entry.id} leaked CJK characters after switching from zh-CN to en-US`,
        ).not.toMatch(CJK_RE);

        expect(
          JSON.stringify(stateEn),
          `${entry.id} emitted CJK characters in en-US mode`,
        ).not.toMatch(CJK_RE);
      }
    },
    20_000,
  );
});
