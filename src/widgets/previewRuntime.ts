import { getVisibleBarActions } from '../canvas-runtime/cardGeometry';
import type { BusEvent, ResolvedLocale, WidgetBundleDto } from '../generated/protocol';
import { getCurrentLocale } from '../i18n';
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
          : computeNextWidgetLayout(
              bundles,
              entry.id,
              entry.package.manifest.defaultSize,
              canvasId,
              getVisibleBarActions(entry.package.manifest).length > 0,
            );
    bundles.push({
      package: entry.package,
      state: null,
      layout,
    });
  }
  return bundles;
}

export function buildSampleEventsForWidget(
  widgetId: string,
  ts = Date.now(),
  locale: ResolvedLocale = getCurrentLocale(),
): BusEvent[] {
  const isZh = locale === 'zh-CN';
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

    case 'com.pulsehub.github-repo':
      return [
        {
          topic: 'dev.github',
          payload: {
            full_name: 'One-h/pulse-hub',
            stargazers_count: 1284,
            open_issues_count: 7,
            forks_count: 96,
            default_branch: 'main',
            language: 'Rust / TypeScript',
          },
          ts,
          source: 'preview:http_poll',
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
            title: isZh ? 'CI 构建通过' : 'CI Build Passed',
            status: 'passed',
            detail: isZh ? 'Rust + Web 全部通过' : 'rust + web green',
          },
          ts: ts - 2000,
          source: 'preview:push',
        },
        {
          topic: 'alerts.webhook',
          payload: {
            title: isZh ? 'Ollama 预热完成' : 'Ollama Warmup',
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

    case 'com.pulsehub.agent-radar':
      return [
        ...[
          { offsetMs: 60_000, claudeR: 1, claudeW: 0, codexR: 1, codexW: 0, agyR: 0 },
          { offsetMs: 45_000, claudeR: 1, claudeW: 0, codexR: 2, codexW: 0, agyR: 1 },
          { offsetMs: 30_000, claudeR: 1, claudeW: 1, codexR: 1, codexW: 0, agyR: 0 },
          { offsetMs: 20_000, claudeR: 1, claudeW: 1, codexR: 1, codexW: 0, agyR: 1 },
          { offsetMs: 10_000, claudeR: 1, claudeW: 1, codexR: 1, codexW: 1, agyR: 0 },
        ].map((pt) => ({
          topic: 'agent.tasks.status',
          payload: {
            totalRunning: pt.claudeR + pt.codexR + pt.agyR,
            totalWaiting: pt.claudeW + pt.codexW,
            activeEngines: pt.agyR > 0 ? 3 : 2,
            installedEngines: 5,
            engines: [
              {
                id: 'claude',
                name: 'Claude Code',
                installed: true,
                running: pt.claudeR,
                waiting: pt.claudeW,
                activeProcesses: 1,
                status: pt.claudeW > 0 ? 'waiting' : 'running',
                source: 'probe',
                lastUpdated: ts - pt.offsetMs,
              },
              {
                id: 'codex',
                name: 'Codex',
                installed: true,
                running: pt.codexR,
                waiting: pt.codexW,
                activeProcesses: 2,
                status: pt.codexW > 0 ? 'waiting' : 'running',
                source: 'probe',
                lastUpdated: ts - pt.offsetMs,
              },
              {
                id: 'agy',
                name: 'AGY',
                installed: true,
                running: pt.agyR,
                waiting: 0,
                activeProcesses: 1,
                status: pt.agyR > 0 ? 'running' : 'idle',
                source: 'probe',
                lastUpdated: ts - pt.offsetMs,
              },
              {
                id: 'opencode',
                name: 'OpenCode',
                installed: true,
                running: 0,
                waiting: 0,
                activeProcesses: 0,
                status: 'idle',
                source: 'none',
                lastUpdated: ts - pt.offsetMs,
              },
              {
                id: 'dsh',
                name: 'DSH',
                installed: true,
                running: 0,
                waiting: 0,
                activeProcesses: 0,
                status: 'idle',
                source: 'none',
                lastUpdated: ts - pt.offsetMs,
              },
            ],
            waitingItems: [],
            updatedAt: ts - pt.offsetMs,
          },
          ts: ts - pt.offsetMs,
          source: 'preview:agent_monitor',
        })),
        {
          topic: 'agent.tasks.status',
          payload: {
            totalRunning: 3,
            totalWaiting: 2,
            activeEngines: 4,
            installedEngines: 5,
            engines: [
              {
                id: 'claude',
                name: 'Claude Code',
                installed: true,
                running: 1,
                waiting: 1,
                activeProcesses: 2,
                status: 'waiting',
                source: 'hybrid',
                lastUpdated: ts - 4000,
              },
              {
                id: 'codex',
                name: 'Codex',
                installed: true,
                running: 1,
                waiting: 1,
                activeProcesses: 2,
                status: 'waiting',
                source: 'probe',
                lastUpdated: ts - 2000,
              },
              {
                id: 'agy',
                name: 'AGY',
                installed: true,
                running: 1,
                waiting: 0,
                activeProcesses: 1,
                status: 'running',
                source: 'acp',
                lastUpdated: ts - 1000,
              },
              {
                id: 'opencode',
                name: 'OpenCode',
                installed: true,
                running: 0,
                waiting: 0,
                activeProcesses: 1,
                status: 'detected',
                source: 'process_only',
                lastUpdated: ts - 3000,
              },
              {
                id: 'dsh',
                name: 'DSH',
                installed: true,
                running: 0,
                waiting: 0,
                activeProcesses: 0,
                status: 'idle',
                source: 'none',
                lastUpdated: ts - 2500,
              },
            ],
            waitingItems: [
              {
                engine: 'claude',
                engineName: 'Claude Code',
                sessionId: 'claude-auth-1',
                label: isZh ? '批准 Bash 测试执行' : 'Approve Bash test run',
                waitingSince: ts - 125_000,
              },
              {
                engine: 'codex',
                engineName: 'Codex',
                sessionId: 'codex-pr56',
                label: isZh ? '审查补丁差异' : 'Review patch diff',
                waitingSince: ts - 42_000,
              },
            ],
            updatedAt: ts,
          },
          ts,
          source: 'preview:agent_monitor',
        },
      ];

    default:
      return [];
  }
}
