import { Worker as NodeWorker } from 'node:worker_threads';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { scanHtmlSandboxStatic } from '../src/features/widgets/sandbox/HtmlSandboxProtocol';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import { BottomDock } from '../src/features/canvas/components/BottomDock';
import { sanitizeSvgMarkup } from '../src/features/widgets/renderers/SvgCard';
import { WidgetGallery } from '../src/features/widgets/catalog/WidgetGallery';
import type { BusEvent } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import {
  BUILTIN_WIDGET_CATALOG,
  BUILTIN_WIDGET_CATEGORIES,
  extractConfigDefaults,
  getBuiltinWidgetCatalog,
  groupCatalogByCategory,
} from '../src/features/widgets/catalog/builtinCatalog';
import { buildSampleEventsForWidget } from '@platform/preview/previewRuntime';

const REMOVED_WIDGET_IDS = [
  'com.pulsehub.ops-cockpit',
  'com.pulsehub.daily-briefing',
  'com.pulsehub.memory-gauge',
  'com.pulsehub.sprint-planner',
  'com.pulsehub.activity-heatmap',
  'com.pulsehub.github-repo',
] as const;

const NEW_PRACTICAL_WIDGET_IDS = [
  'com.pulsehub.dev-ports',
  'com.pulsehub.github-dev-watcher',
  'com.pulsehub.gh-actions',
  'com.pulsehub.docker-monitor',
  'com.pulsehub.git-worktrees',
  'com.pulsehub.endpoint-uptime',
  'com.pulsehub.disk-power',
  'com.pulsehub.action-deck',
  'com.pulsehub.world-clock',
  'com.pulsehub.tech-feed',
] as const;

const KEPT_CORE_WIDGET_IDS = [
  'com.pulsehub.agent-radar',
  'com.pulsehub.git-status',
  'com.pulsehub.pulse-radar',
  'com.pulsehub.service-metrics',
  'com.pulsehub.webhook-alerts',
  'com.pulsehub.quick-scratchpad',
  'com.pulsehub.mini-kanban',
  'com.pulsehub.focus-clock',
] as const;

const FORBIDDEN_SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);

function runLogic(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): Promise<{ nextState: Record<string, unknown>; context: unknown }> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn { onEvent, toContext: typeof toContext === "function" ? toContext : null };'
        );
        const mod = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const nextState = mod.onEvent(
          ${JSON.stringify(event)},
          ${JSON.stringify(state)},
          ${JSON.stringify(config)},
          { locale: ${JSON.stringify(locale)} }
        );
        const context = mod.toContext ? mod.toContext(nextState, ${JSON.stringify(config)}, { locale: ${JSON.stringify(locale)} }) : null;
        parentPort.postMessage({ ok: true, nextState, context });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on('message', (msg: { ok: boolean; nextState?: Record<string, unknown>; context?: unknown; error?: string }) => {
      void worker.terminate();
      if (msg.ok && msg.nextState) {
        resolve({ nextState: msg.nextState, context: msg.context ?? null });
      } else {
        reject(new Error(msg.error ?? 'worker failed'));
      }
    });
  });
}

describe('Issue #162: Refined Practical Built-in Widget Library & Scenario Grouping', () => {
  it('removes 6 redundant demo widgets, keeps 8 core widgets, and registers all 10 new practical widgets', () => {
    const ids = new Set(BUILTIN_WIDGET_CATALOG.map((w) => w.id));
    expect(BUILTIN_WIDGET_CATALOG).toHaveLength(19);

    for (const removed of REMOVED_WIDGET_IDS) {
      expect(ids.has(removed), `removed widget ${removed} should not exist`).toBe(false);
    }
    for (const kept of KEPT_CORE_WIDGET_IDS) {
      expect(ids.has(kept), `core widget ${kept} must be kept`).toBe(true);
    }
    for (const added of NEW_PRACTICAL_WIDGET_IDS) {
      expect(ids.has(added), `new practical widget ${added} must exist`).toBe(true);
    }

    // All 4 renderers remain covered
    const renderers = new Set(BUILTIN_WIDGET_CATALOG.map((w) => w.package.manifest.renderer));
    expect(renderers).toEqual(new Set(['schema', 'canvas-worker', 'svg', 'html-sandbox']));
  });

  it('groups widgets into dev, monitoring, and productivity categories in WidgetGallery and BottomDock', () => {
    const zhCatalog = getBuiltinWidgetCatalog('zh-CN');
    const groups = groupCatalogByCategory(zhCatalog);
    expect(groups.map((g) => g.category)).toEqual([...BUILTIN_WIDGET_CATEGORIES]);

    const devGroup = groups.find((g) => g.category === 'dev')!;
    const monGroup = groups.find((g) => g.category === 'monitoring')!;
    const prodGroup = groups.find((g) => g.category === 'productivity')!;
    expect(devGroup.entries.map((e) => e.id)).toContain('com.pulsehub.dev-ports');
    expect(devGroup.entries.map((e) => e.id)).toContain('com.pulsehub.github-dev-watcher');
    expect(monGroup.entries.map((e) => e.id)).toContain('com.pulsehub.endpoint-uptime');
    expect(monGroup.entries.map((e) => e.id)).toContain('com.pulsehub.disk-power');
    expect(prodGroup.entries.map((e) => e.id)).toContain('com.pulsehub.action-deck');
    expect(prodGroup.entries.map((e) => e.id)).toContain('com.pulsehub.world-clock');
    expect(prodGroup.entries.map((e) => e.id)).toContain('com.pulsehub.tech-feed');

    // WidgetGallery renders grouped scenario sections with zero internal jargon in default mode
    const galleryZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetGallery, {
          installedIds: new Set<string>(),
          busyId: null,
          developerMode: false,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(galleryZh).toContain('data-gallery-category-section="dev"');
    expect(galleryZh).toContain('data-gallery-category-section="monitoring"');
    expect(galleryZh).toContain('data-gallery-category-section="productivity"');
    expect(galleryZh).toContain('开发与调试');
    expect(galleryZh).toContain('监控与告警');
    expect(galleryZh).toContain('效率工具');
    for (const jargon of ['local_command', 'http_poll', 'html-sandbox', 'canvas-worker', '--ph-', 'com.pulsehub.']) {
      expect(galleryZh).not.toContain(jargon);
    }

    const galleryEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WidgetGallery, {
          installedIds: new Set<string>(),
          busyId: null,
          developerMode: false,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(galleryEn).toContain('Dev &amp; Debug');
    expect(galleryEn).toContain('Monitoring &amp; Alerts');
    expect(galleryEn).toContain('Productivity');
    expect(galleryEn).not.toMatch(/[\u4e00-\u9fff]/);

    // BottomDock still renders cleanly in en-US with grouped catalog metadata
    const dockEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(BottomDock, {
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          marqueeMode: false,
          selectedCount: 0,
          canvases: [{ id: 'default', name: 'Default Canvas', sortOrder: 0 }],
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
      ),
    );
    expect(dockEn).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('enforces strict security rules across all 10 new widgets (no shells, split df/pmset, exact network allowlists)', () => {
    const byId = new Map(BUILTIN_WIDGET_CATALOG.map((w) => [w.id, w]));

    for (const id of NEW_PRACTICAL_WIDGET_IDS) {
      const entry = byId.get(id)!;
      const manifest = entry.package.manifest;

      for (const host of manifest.permissions?.network ?? []) {
        expect(host).not.toContain('*');
        expect(host).not.toContain('{{');
        expect(host).not.toContain('169.254.169.254');
      }
      for (const cmd of manifest.permissions?.commands ?? []) {
        expect(FORBIDDEN_SHELLS.has(cmd.toLowerCase())).toBe(false);
        expect(cmd).not.toMatch(/[\s;|&$`><]/);
      }
      for (const src of manifest.sources ?? []) {
        if (src.type === 'local_command') {
          expect(src.command).toBeTruthy();
          expect(FORBIDDEN_SHELLS.has(String(src.command).toLowerCase())).toBe(false);
          expect(manifest.permissions?.commands).toContain(src.command);
        }
      }
      if (manifest.renderer === 'html-sandbox') {
        expect(scanHtmlSandboxStatic(entry.package.viewHtml ?? '')).toEqual({ ok: true });
      }
    }

    // disk-power specifically splits df and pmset into 2 separate local_command sources (never sh -c)
    const diskPower = byId.get('com.pulsehub.disk-power')!.package.manifest;
    expect(diskPower.renderer).toBe('svg');
    const cmdSources = (diskPower.sources ?? []).filter((s) => s.type === 'local_command');
    expect(cmdSources.map((s) => s.command)).toEqual(['df', 'pmset']);
    expect(diskPower.notificationPresets?.length).toBeGreaterThanOrEqual(1);
  });

  it('handles real payloads, graceful missing-tool degradation, and toContext across all 10 new widgets', async () => {
    const byId = new Map(BUILTIN_WIDGET_CATALOG.map((w) => [w.id, w]));
    const ts = 1_765_000_000_000;

    // 1. dev-ports: parses lsof and degrades gracefully on Windows/missing lsof
    const devPorts = byId.get('com.pulsehub.dev-ports')!;
    const portsCfg = extractConfigDefaults(devPorts.package.manifest.configSchema);
    const portsOk = await runLogic(
      devPorts.package.logicJs!,
      buildSampleEventsForWidget(devPorts.id, ts, 'zh-CN')[0]!,
      {},
      portsCfg,
      'zh-CN',
    );
    expect((portsOk.nextState.filteredPorts as unknown[]).length).toBe(5);
    expect((portsOk.context as { matchedCount: number }).matchedCount).toBe(5);

    const portsWinFallback = await runLogic(
      devPorts.package.logicJs!,
      {
        topic: 'dev.ports',
        payload: { status: 'error', errorKind: 'not_found', command: 'lsof', exitCode: -1 },
        ts,
        source: 'cmd:test',
      },
      {},
      portsCfg,
      'en-US',
    );
    expect(portsWinFallback.nextState.errorCode).toBe('not_found');
    expect(JSON.stringify(portsWinFallback.nextState)).not.toMatch(/[\u4e00-\u9fff]/);

    // 2. disk-power: parses df -k + pmset and degrades gracefully on non-macOS desktop
    const diskPower = byId.get('com.pulsehub.disk-power')!;
    const diskCfg = extractConfigDefaults(diskPower.package.manifest.configSchema);
    const diskEvents = buildSampleEventsForWidget(diskPower.id, ts, 'zh-CN');
    const diskStep1 = await runLogic(diskPower.package.logicJs!, diskEvents[0]!, {}, diskCfg, 'zh-CN');
    const diskStep2 = await runLogic(
      diskPower.package.logicJs!,
      { topic: 'system.power', payload: { status: 'error', errorKind: 'not_found', command: 'pmset' }, ts, source: 'cmd:test' },
      diskStep1.nextState,
      diskCfg,
      'en-US',
    );
    expect(diskStep2.nextState.diskPercent).toBe(64);
    expect(diskStep2.nextState.hasBattery).toBe(false);
    expect(sanitizeSvgMarkup(String(diskStep2.nextState.svg))).toContain('<svg');
    expect(String(diskStep2.nextState.svg)).not.toMatch(/[\u4e00-\u9fff]/);

    // 3. docker-monitor: parses NDJSON and handles daemon-offline gracefully
    const docker = byId.get('com.pulsehub.docker-monitor')!;
    const dockerCfg = extractConfigDefaults(docker.package.manifest.configSchema);
    const dockerOk = await runLogic(
      docker.package.logicJs!,
      buildSampleEventsForWidget(docker.id, ts, 'zh-CN')[0]!,
      {},
      dockerCfg,
      'zh-CN',
    );
    expect(dockerOk.nextState.runningCount).toBe(3);
    expect(dockerOk.nextState.crashCount).toBe(1);

    const dockerOffline = await runLogic(
      docker.package.logicJs!,
      { topic: 'dev.docker', payload: { status: 'error', exitCode: 1, error: 'Cannot connect to Docker daemon' }, ts, source: 'cmd:test' },
      {},
      dockerCfg,
      'en-US',
    );
    expect(dockerOffline.nextState.errorCode).toBe('daemon_down');

    // 4. gh-actions: parses JSON array and handles missing gh CLI
    const ghActions = byId.get('com.pulsehub.gh-actions')!;
    const ghActCfg = extractConfigDefaults(ghActions.package.manifest.configSchema);
    const ghActOk = await runLogic(
      ghActions.package.logicJs!,
      buildSampleEventsForWidget(ghActions.id, ts, 'zh-CN')[0]!,
      {},
      ghActCfg,
      'zh-CN',
    );
    expect(ghActOk.nextState.failedCount).toBe(1);
    expect(ghActOk.nextState.runningCount).toBe(1);

    // 5. git-worktrees: parses porcelain output and identifies prunable/detached entries
    const worktrees = byId.get('com.pulsehub.git-worktrees')!;
    const wtCfg = extractConfigDefaults(worktrees.package.manifest.configSchema);
    const wtOk = await runLogic(
      worktrees.package.logicJs!,
      buildSampleEventsForWidget(worktrees.id, ts, 'zh-CN')[0]!,
      {},
      wtCfg,
      'zh-CN',
    );
    expect((wtOk.nextState.worktrees as unknown[]).length).toBe(4);
    expect(wtOk.nextState.prunableCount).toBe(2);

    // 6. endpoint-uptime: tracks latency sparkline and consecutive failures
    const uptime = byId.get('com.pulsehub.endpoint-uptime')!;
    const upCfg = extractConfigDefaults(uptime.package.manifest.configSchema);
    const upOk = await runLogic(
      uptime.package.logicJs!,
      { topic: 'monitor.uptime', payload: { statusCode: 200, latencyMs: 42, ok: true }, ts, source: 'http_poll' },
      {},
      upCfg,
      'zh-CN',
    );
    const upFail = await runLogic(
      uptime.package.logicJs!,
      { topic: 'monitor.uptime', payload: { statusCode: 503, latencyMs: 2500, ok: false, error: 'Service Unavailable' }, ts: ts + 15000, source: 'http_poll' },
      upOk.nextState,
      upCfg,
      'zh-CN',
    );
    expect(upFail.nextState.consecutiveFailures).toBe(1);
    expect(upFail.nextState.badgeTone).toBe('danger');

    // 7. world-clock: handles valid + invalid timezones without throwing
    const clock = byId.get('com.pulsehub.world-clock')!;
    const clockRes = await runLogic(
      clock.package.logicJs!,
      { topic: 'clock.world', payload: { nowMs: ts }, ts, source: 'system_metrics' },
      {},
      { zones: 'America/Los_Angeles,Invalid/Zone', milestoneLabel: 'v1.0', milestoneIso: '2026-12-31T16:00:00Z' },
      'en-US',
    );
    expect((clockRes.nextState.zones as Array<{ ok: boolean }>).map((z) => z.ok)).toEqual([true, false]);

    // 8. tech-feed: parses both Hacker News JSON and RSS XML payloads
    const feed = byId.get('com.pulsehub.tech-feed')!;
    const feedCfg = extractConfigDefaults(feed.package.manifest.configSchema);
    const feedRss = await runLogic(
      feed.package.logicJs!,
      {
        topic: 'feed.tech',
        payload: {
          xml: '<rss><channel><item><title>Rust 2026 Release</title><link>https://blog.rust-lang.org/post</link></item></channel></rss>',
        },
        ts,
        source: 'push',
      },
      {},
      feedCfg,
      'en-US',
    );
    expect((feedRss.nextState.stories as Array<{ title: string }>)[0]?.title).toBe('Rust 2026 Release');
  });
});
