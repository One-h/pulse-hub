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

    case 'com.pulsehub.git-status':
      return [
        {
          topic: 'dev.git',
          payload: {
            repo: 'One-h/pulse-hub',
            stdout: [
              '## feat/issue-162-builtin-practical-widgets...origin/main [ahead 1]',
              ' M src/components/WidgetGallery.tsx',
              ' M src/widgets/builtinCatalog.ts',
              '?? widgets/com.pulsehub.dev-ports/',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.dev-ports':
      return [
        {
          topic: 'dev.ports',
          payload: {
            stdout: [
              'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
              'node    41208 dev   22u  IPv4 0x91ab      0t0  TCP 127.0.0.1:5173 (LISTEN)',
              'pulse   38910 dev   14u  IPv4 0x92bc      0t0  TCP 127.0.0.1:4820 (LISTEN)',
              'postgres 29110 dev   9u  IPv4 0x93cd      0t0  TCP 127.0.0.1:5432 (LISTEN)',
              'redis   29402 dev    8u  IPv4 0x94de      0t0  TCP 127.0.0.1:6379 (LISTEN)',
              'uvicorn 45190 dev   11u  IPv4 0x95ef      0t0  TCP *:8000 (LISTEN)',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.github-dev-watcher':
      return [
        {
          topic: 'dev.github.repo',
          payload: {
            full_name: 'One-h/pulse-hub',
            stargazers_count: 1420,
            forks_count: 108,
            default_branch: 'main',
          },
          ts: ts - 6000,
          source: 'preview:http_poll',
        },
        {
          topic: 'dev.github.prs',
          payload: [
            {
              number: 164,
              title: 'feat(widgets): practical built-in catalog grouping',
              user: { login: 'One-h' },
              head: { ref: 'feat/issue-162-builtin-practical-widgets' },
              draft: false,
              mergeable: true,
              ciStatus: 'passing',
            },
            {
              number: 161,
              title: 'fix(acp): queued turn status sync on reconnect',
              user: { login: 'alex-dev' },
              head: { ref: 'fix/acp-queue-sync' },
              draft: false,
              mergeable: false,
              ciStatus: 'failure',
            },
            {
              number: 159,
              title: 'feat(edge): remember drawer zoom per display',
              user: { login: 'mira-ui' },
              head: { ref: 'feat/edge-zoom-memory' },
              draft: true,
              mergeable: true,
              ciStatus: 'pending',
            },
          ],
          ts: ts - 4000,
          source: 'preview:http_poll',
        },
        {
          topic: 'dev.github.issues',
          payload: [
            {
              number: 165,
              title: 'Expose dependency-aware issue queue in watcher',
              user: { login: 'One-h' },
              labels: [{ name: 'enhancement' }],
              body: 'Depends-on: #162\nWait until built-in practical widgets land before dispatching.',
              comments: 3,
            },
            {
              number: 162,
              title: 'Add high-frequency built-in practical widgets',
              user: { login: 'One-h' },
              labels: [{ name: 'enhancement' }],
              comments: 4,
            },
            {
              number: 158,
              title: 'Support custom timeout threshold on endpoint probe',
              user: { login: 'dev-ops' },
              labels: [{ name: 'bug' }],
              body: 'Depends-on: #140\nPrerequisite endpoint probe refactor is already closed.',
              comments: 2,
            },
          ],
          ts: ts - 2000,
          source: 'preview:http_poll',
        },
        {
          topic: 'dev.github.runs',
          payload: {
            workflow_runs: [
              {
                id: 9012,
                name: 'CI / Rust + Web',
                head_branch: 'main',
                status: 'completed',
                conclusion: 'success',
              },
              {
                id: 9011,
                name: 'CI / Rust + Web',
                head_branch: 'fix/acp-queue-sync',
                status: 'completed',
                conclusion: 'failure',
              },
              {
                id: 9010,
                name: 'Release Build',
                head_branch: 'main',
                status: 'completed',
                conclusion: 'success',
              },
            ],
          },
          ts,
          source: 'preview:http_poll',
        },
      ];

    case 'com.pulsehub.gh-actions':
      return [
        {
          topic: 'dev.gh.actions',
          payload: [
            {
              databaseId: 88214,
              workflowName: 'CI / Full Check',
              displayTitle: 'feat: built-in practical widgets',
              headBranch: 'feat/issue-162',
              status: 'in_progress',
              conclusion: '',
              durationSec: 84,
              event: 'pull_request',
            },
            {
              databaseId: 88210,
              workflowName: 'CI / Full Check',
              displayTitle: 'fix: clean legacy test refs',
              headBranch: 'fix/acp-queue-sync',
              status: 'completed',
              conclusion: 'failure',
              durationSec: 162,
              event: 'pull_request',
            },
            {
              databaseId: 88198,
              workflowName: 'Release Desktop',
              displayTitle: 'v0.6.4 macOS + Windows',
              headBranch: 'main',
              status: 'completed',
              conclusion: 'success',
              durationSec: 295,
              event: 'push',
            },
            {
              databaseId: 88184,
              workflowName: 'CI / Full Check',
              displayTitle: 'chore: bump workspace deps',
              headBranch: 'main',
              status: 'completed',
              conclusion: 'success',
              durationSec: 141,
              event: 'push',
            },
          ],
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.docker-monitor':
      return [
        {
          topic: 'dev.docker',
          payload: {
            stdout: [
              JSON.stringify({
                ID: 'a1b2c3d4e5f6',
                Names: 'pulse-postgres',
                Image: 'postgres:16-alpine',
                State: 'running',
                Status: 'Up 3 hours (healthy)',
                Ports: '127.0.0.1:5432->5432/tcp',
              }),
              JSON.stringify({
                ID: 'b2c3d4e5f6a1',
                Names: 'pulse-redis',
                Image: 'redis:7-alpine',
                State: 'running',
                Status: 'Up 3 hours',
                Ports: '127.0.0.1:6379->6379/tcp',
              }),
              JSON.stringify({
                ID: 'c3d4e5f6a1b2',
                Names: 'worker-ingest',
                Image: 'pulse/worker:dev',
                State: 'exited',
                Status: 'Exited (137) 4 minutes ago',
                Ports: '',
              }),
              JSON.stringify({
                ID: 'd4e5f6a1b2c3',
                Names: 'local-grafana',
                Image: 'grafana/grafana:11',
                State: 'running',
                Status: 'Up 2 days',
                Ports: '0.0.0.0:3000->3000/tcp',
              }),
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.git-worktrees':
      return [
        {
          topic: 'dev.git.worktrees',
          payload: {
            stdout: [
              'worktree /Users/dev/workspace/pulse-hub',
              'HEAD 885fab7012a4',
              'branch refs/heads/main',
              '',
              'worktree /Users/dev/worktrees/pulse-hub/issue-162-builtin-practical-widgets',
              'HEAD c91e2041f8b3',
              'branch refs/heads/feat/issue-162-builtin-practical-widgets',
              '',
              'worktree /Users/dev/worktrees/pulse-hub/issue-151-hotfix-replay',
              'HEAD 4b70ac1189de',
              'detached',
              '',
              'worktree /Users/dev/worktrees/pulse-hub/issue-139-old-cleanup',
              'HEAD 12aa98f034bc',
              'branch refs/heads/fix/issue-139-cleanup',
              'prunable gitdir file points to non-existent location',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.endpoint-uptime':
      return [
        { statusCode: 200, latencyMs: 24, ok: true },
        { statusCode: 200, latencyMs: 31, ok: true },
        { statusCode: 200, latencyMs: 28, ok: true },
        { statusCode: 200, latencyMs: 42, ok: true },
        { statusCode: 200, latencyMs: 36, ok: true },
        { statusCode: 200, latencyMs: 29, ok: true },
      ].map((sample, idx) => ({
        topic: 'monitor.uptime',
        payload: {
          serviceName: 'Local API Gateway',
          url: 'http://127.0.0.1:4820/api/v1/health',
          ...sample,
        },
        ts: ts - (5 - idx) * 15_000,
        source: 'preview:http_poll',
      }));

    case 'com.pulsehub.disk-power':
      return [
        {
          topic: 'system.disk',
          payload: {
            stdout: [
              'Filesystem   1024-blocks      Used Available Capacity iused ifree %iused Mounted on',
              '/dev/disk3s5   971350180 621664115 349686065    64%  420102 3496860650 0% /',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts: ts - 1000,
          source: 'preview:local_command',
        },
        {
          topic: 'system.power',
          payload: {
            stdout: [
              "Now drawing from 'Battery Power'",
              ' -InternalBattery-0 (id=19071075)\t84%; discharging; 5:28 remaining present: true',
            ].join('\n'),
            exitCode: 0,
            status: 'ok',
          },
          ts,
          source: 'preview:local_command',
        },
      ];

    case 'com.pulsehub.action-deck':
      return [
        {
          topic: 'deck.trigger',
          payload: {
            label: isZh ? '今日工作复盘' : 'Daily Recap',
          },
          ts,
          source: 'preview:push',
        },
      ];

    case 'com.pulsehub.world-clock':
      return [
        {
          topic: 'clock.world',
          payload: {
            cpuPercent: 18.2,
            nowMs: ts,
            status: 'ok',
          },
          ts,
          source: 'preview:system_metrics',
        },
      ];

    case 'com.pulsehub.tech-feed':
      return [
        {
          topic: 'feed.tech',
          payload: {
            hits: [
              {
                objectID: 'hn-1',
                title: 'Local-First Desktop Workspaces with Zero Idle CPU',
                url: 'https://engineering.example.dev/local-first-zero-idle',
                points: 418,
                num_comments: 142,
                author: 'rustacean',
              },
              {
                objectID: 'hn-2',
                title: 'SQLite WAL Tuning Patterns for High-Frequency Telemetry',
                url: 'https://sqlite.org/wal-notes',
                points: 312,
                num_comments: 89,
                author: 'dbcraft',
              },
              {
                objectID: 'hn-3',
                title: 'Show HN: Deterministic Notification Rules for Dev Tools',
                url: 'https://github.com/One-h/pulse-hub',
                points: 245,
                num_comments: 64,
                author: 'One-h',
              },
              {
                objectID: 'hn-4',
                title: 'OffscreenCanvas Isolation Without Main-Thread Jank',
                url: 'https://web.dev/articles/offscreen-canvas',
                points: 189,
                num_comments: 51,
                author: 'canvasdev',
              },
              {
                objectID: 'hn-5',
                title: 'Practical Git Worktree Workflows for Parallel Reviews',
                url: 'https://git-scm.com/docs/git-worktree',
                points: 154,
                num_comments: 47,
                author: 'gitpro',
              },
            ],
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
