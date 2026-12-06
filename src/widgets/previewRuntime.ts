import type { BusEvent, WidgetBundleDto } from '../generated/protocol';
import { BUILTIN_WIDGET_CATALOG, computeNextWidgetLayout } from './builtinCatalog';

export function buildPreviewStarterBundles(canvasId = 'default'): WidgetBundleDto[] {
  const starters = BUILTIN_WIDGET_CATALOG.filter((entry) => entry.starter);
  const bundles: WidgetBundleDto[] = [];
  for (const entry of starters) {
    const layout =
      entry.id === 'com.pulsehub.pulse-radar'
        ? {
            canvasId,
            widgetId: entry.id,
            x: 60,
            y: 80,
            w: entry.package.manifest.defaultSize.w,
            h: entry.package.manifest.defaultSize.h,
            visible: true,
            zIndex: 1,
          }
        : entry.id === 'com.pulsehub.service-metrics'
          ? {
              canvasId,
              widgetId: entry.id,
              x: 440,
              y: 80,
              w: entry.package.manifest.defaultSize.w,
              h: entry.package.manifest.defaultSize.h,
              visible: true,
              zIndex: 2,
            }
          : computeNextWidgetLayout(bundles, entry.id, entry.package.manifest.defaultSize, canvasId);
    bundles.push({
      package: entry.package,
      state: null,
      layout,
    });
  }
  return bundles;
}

export function buildSampleEventsForWidget(widgetId: string, ts = Date.now()): BusEvent[] {
  switch (widgetId) {
    case 'com.pulsehub.pulse-radar':
      return [
        22.4, 26.8, 31.5, 29.0, 34.2, 38.6, 35.1, 41.8, 37.4, 33.9,
      ].map((cpuPercent, idx) => ({
        topic: 'system.pulse',
        payload: { cpuPercent, value: cpuPercent, status: 'ok' },
        ts: ts - (9 - idx) * 2000,
        source: 'preview:system_metrics',
      }));

    case 'com.pulsehub.service-metrics':
      return [
        {
          topic: 'system.metrics',
          payload: {
            cpuPercent: 33.9,
            cpuCores: 10,
            memoryUsedMb: 11680,
            memoryTotalMb: 16384,
            memoryPercent: 71.3,
            status: 'ok',
          },
          ts,
          source: 'preview:system_metrics',
        },
      ];

    case 'com.pulsehub.focus-clock':
      return [
        {
          topic: 'focus.timer',
          payload: {
            mode: 'focus',
            label: 'Deep Work',
            remainingSec: 18 * 60 + 24,
            totalSec: 25 * 60,
            cycle: 2,
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.memory-gauge':
      return [
        {
          topic: 'system.memory',
          payload: {
            memoryUsedMb: 11264,
            memoryTotalMb: 16384,
            memoryPercent: 68.8,
            cpuPercent: 28.4,
            status: 'ok',
          },
          ts,
          source: 'preview:system_metrics',
        },
      ];

    case 'com.pulsehub.git-status':
      return [
        {
          topic: 'dev.git',
          payload: {
            repo: 'One-h/pulse-hub',
            stdout: [
              '## feat/issue-6-more-example-widgets...origin/main [ahead 1]',
              ' M src/App.tsx',
              ' M src/components/SettingsModal.tsx',
              '?? widgets/com.pulsehub.focus-clock/',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.webhook-alerts':
      return [
        {
          topic: 'bus.health',
          payload: { status: 'ok', version: '0.1.0' },
          ts: ts - 4000,
          source: 'preview:http_poll',
        },
        {
          topic: 'ci.build',
          payload: {
            title: 'CI Build Passed',
            status: 'passed',
            detail: 'rust + web green',
          },
          ts: ts - 2000,
          source: 'preview:push',
        },
        {
          topic: 'alerts.webhook',
          payload: {
            title: 'Ollama Warmup',
            detail: '11434 · 42ms',
            severity: 'info',
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.ops-cockpit':
      return [
        {
          topic: 'ops.cockpit',
          payload: {
            cpuPercent: 31.4,
            memoryUsedMb: 11264,
            memoryTotalMb: 16384,
            memoryPercent: 68.8,
            latencyMs: 18,
            rps: 608,
          },
          ts,
          source: 'preview:system_metrics',
        },
      ];

    case 'com.pulsehub.sprint-planner':
      return [
        {
          topic: 'focus.timer',
          payload: {
            mode: 'focus',
            label: 'Deep Work',
            remainingSec: 21 * 60,
            totalSec: 25 * 60,
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.activity-heatmap':
      return [
        {
          topic: 'system.pulse',
          payload: {
            cpuPercent: 46.8,
            memoryPercent: 67.4,
            status: 'ok',
          },
          ts: ts - 2000,
          source: 'preview:system_metrics',
        },
        {
          topic: 'focus.timer',
          payload: {
            mode: 'focus',
            label: 'Deep Work',
            remainingSec: 19 * 60,
            totalSec: 25 * 60,
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.quick-scratchpad':
      return [
        {
          topic: 'focus.timer',
          payload: {
            mode: 'focus',
            label: 'Deep Work',
            remainingSec: 18 * 60,
            totalSec: 25 * 60,
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.mini-kanban':
      return [
        {
          topic: 'ci.build',
          payload: {
            title: 'CI Build #55',
            status: 'passed',
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.daily-briefing':
      return [
        {
          topic: 'system.pulse',
          payload: {
            cpuPercent: 34.6,
            memoryPercent: 64.2,
            status: 'ok',
          },
          ts: ts - 2000,
          source: 'preview:system_metrics',
        },
        {
          topic: 'focus.timer',
          payload: {
            mode: 'focus',
            label: 'Deep Work',
            remainingSec: 14 * 60,
            totalSec: 25 * 60,
          },
          ts,
          source: 'preview:push',
        },
      ];

    default:
      return [];
  }
}
