import { HUB_TOPICS, type BusEvent, type ResolvedLocale } from '@contracts';
import { getCurrentLocale } from '@shared/i18n';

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

    case 'com.pulsehub.agent-ops': {
      const hourMs = 3_600_000;
      const dayMs = 86_400_000;
      const buildWindow = (preset: '24h' | '7d' | '30d') => {
        if (preset === '24h') {
          return {
            overview: {
              activeSessions: 4,
              errorSessions: 0,
              totalTurns: 28,
              userTurns: 14,
              assistantTurns: 14,
              toolCalls: 46,
              toolFailures: 2,
              toolErrorRate: 4.3,
              artifactsTotal: 5,
              artifactsByKind: { rich: 2, graph: 1, pr: 1, markdown: 1, html: 0 },
              routesTotal: 6,
              routesDelivered: 6,
              routesFailed: 0,
              routesDedupSkipped: 1,
              routeSuccessRate: 100.0,
              hitlTotal: 3,
              hitlAnswered: 3,
              hitlDismissed: 0,
              hitlTimeout: 0,
              hitlCancelled: 0,
              hitlPending: 0,
              hitlResolvedRate: 100.0,
              hitlMedianWaitMs: 11_000,
              hitlWaitSamples: 3,
            },
            dailyTrend: [0, 1, 2, 0, 0, 2, 4, 3, 5, 4, 3, 4].map((turns, i) => ({
              bucketStartMs: ts - (12 - i) * 2 * hourMs,
              label: `${String((i * 2) % 24).padStart(2, '0')}:00`,
              turns,
              artifacts: i % 3 === 0 ? 1 : 0,
              toolCalls: turns * 2,
              routes: i % 2 === 0 ? 1 : 0,
            })),
            byEngine: [
              { engine: 'claude', sessions: 2, turns: 14, toolCalls: 24, toolFailures: 1, errorSessions: 0 },
              { engine: 'codex', sessions: 1, turns: 8, toolCalls: 14, toolFailures: 1, errorSessions: 0 },
              { engine: 'agy', sessions: 1, turns: 6, toolCalls: 8, toolFailures: 0, errorSessions: 0 },
            ],
            topRules: [
              {
                ruleId: 'rule-pr-review',
                ruleName: isZh ? 'PR 自动巡检' : 'PR Auto Review',
                triggers: 4,
                delivered: 4,
                failed: 0,
                dedupSkipped: 1,
                successRate: 100.0,
                lastStatus: 'delivered',
                lastRoutedAt: ts - 1800_000,
              },
              {
                ruleId: 'rule-ci-watch',
                ruleName: isZh ? 'CI 失败分诊' : 'CI Failure Triage',
                triggers: 2,
                delivered: 2,
                failed: 0,
                dedupSkipped: 0,
                successRate: 100.0,
                lastStatus: 'delivered',
                lastRoutedAt: ts - 5400_000,
              },
            ],
            topTools: [
              { toolName: 'read_file', calls: 18, failures: 0, errorRate: 0.0 },
              { toolName: 'Bash', calls: 14, failures: 2, errorRate: 14.3 },
              { toolName: 'canvas_deliver', calls: 8, failures: 0, errorRate: 0.0 },
              { toolName: 'edit_file', calls: 6, failures: 0, errorRate: 0.0 },
            ],
            window: {
              windowHours: 24,
              preset: '24h',
              granularity: 'hour',
              sinceMs: ts - 24 * hourMs,
              untilMs: ts,
              canvasId: null,
            },
            generatedAt: ts,
          };
        }

        if (preset === '30d') {
          return {
            overview: {
              activeSessions: 42,
              errorSessions: 3,
              totalTurns: 368,
              userTurns: 184,
              assistantTurns: 184,
              toolCalls: 612,
              toolFailures: 26,
              toolErrorRate: 4.2,
              artifactsTotal: 54,
              artifactsByKind: { rich: 22, graph: 12, pr: 11, markdown: 6, html: 3 },
              routesTotal: 78,
              routesDelivered: 71,
              routesFailed: 5,
              routesDedupSkipped: 2,
              routeSuccessRate: 93.4,
              hitlTotal: 29,
              hitlAnswered: 25,
              hitlDismissed: 2,
              hitlTimeout: 2,
              hitlCancelled: 0,
              hitlPending: 0,
              hitlResolvedRate: 93.1,
              hitlMedianWaitMs: 18_500,
              hitlWaitSamples: 27,
            },
            dailyTrend: [8, 12, 14, 10, 18, 22, 16, 15, 24, 19, 28, 25, 20, 31].map((turns, i) => ({
              bucketStartMs: ts - (14 - i) * 2 * dayMs,
              label: `D-${14 - i}`,
              turns,
              artifacts: Math.max(1, Math.floor(turns / 6)),
              toolCalls: turns * 2,
              routes: Math.max(1, Math.floor(turns / 4)),
            })),
            byEngine: [
              { engine: 'claude', sessions: 16, turns: 148, toolCalls: 248, toolFailures: 11, errorSessions: 1 },
              { engine: 'codex', sessions: 12, turns: 112, toolCalls: 196, toolFailures: 9, errorSessions: 1 },
              { engine: 'agy', sessions: 9, turns: 76, toolCalls: 118, toolFailures: 4, errorSessions: 1 },
              { engine: 'opencode', sessions: 3, turns: 20, toolCalls: 32, toolFailures: 2, errorSessions: 0 },
              { engine: 'dsh', sessions: 2, turns: 12, toolCalls: 18, toolFailures: 0, errorSessions: 0 },
            ],
            topRules: [
              {
                ruleId: 'rule-ci-watch',
                ruleName: isZh ? 'CI 失败分诊' : 'CI Failure Triage',
                triggers: 28,
                delivered: 24,
                failed: 3,
                dedupSkipped: 1,
                successRate: 88.9,
                lastStatus: 'failed',
                lastRoutedAt: ts - 3600_000,
              },
              {
                ruleId: 'rule-pr-review',
                ruleName: isZh ? 'PR 自动巡检' : 'PR Auto Review',
                triggers: 32,
                delivered: 30,
                failed: 2,
                dedupSkipped: 0,
                successRate: 93.8,
                lastStatus: 'delivered',
                lastRoutedAt: ts - 7200_000,
              },
              {
                ruleId: 'rule-release-notes',
                ruleName: isZh ? '发版简报推送' : 'Release Brief Dispatch',
                triggers: 18,
                delivered: 17,
                failed: 0,
                dedupSkipped: 1,
                successRate: 100.0,
                lastStatus: 'delivered',
                lastRoutedAt: ts - 18_000_000,
              },
            ],
            topTools: [
              { toolName: 'read_file', calls: 210, failures: 2, errorRate: 1.0 },
              { toolName: 'Bash', calls: 168, failures: 16, errorRate: 9.5 },
              { toolName: 'edit_file', calls: 102, failures: 4, errorRate: 3.9 },
              { toolName: 'canvas_deliver', calls: 74, failures: 1, errorRate: 1.4 },
              { toolName: 'search_grep', calls: 58, failures: 3, errorRate: 5.2 },
            ],
            window: {
              windowHours: 720,
              preset: '30d',
              granularity: 'day',
              sinceMs: ts - 30 * dayMs,
              untilMs: ts,
              canvasId: null,
            },
            generatedAt: ts,
          };
        }

        // Default 7d window
        return {
          overview: {
            activeSessions: 14,
            errorSessions: 1,
            totalTurns: 118,
            userTurns: 59,
            assistantTurns: 59,
            toolCalls: 196,
            toolFailures: 9,
            toolErrorRate: 4.6,
            artifactsTotal: 18,
            artifactsByKind: { rich: 8, graph: 4, pr: 3, markdown: 2, html: 1 },
            routesTotal: 24,
            routesDelivered: 21,
            routesFailed: 2,
            routesDedupSkipped: 1,
            routeSuccessRate: 91.3,
            hitlTotal: 11,
            hitlAnswered: 9,
            hitlDismissed: 1,
            hitlTimeout: 1,
            hitlCancelled: 0,
            hitlPending: 0,
            hitlResolvedRate: 90.9,
            hitlMedianWaitMs: 14_500,
            hitlWaitSamples: 10,
          },
          dailyTrend: [12, 16, 14, 22, 18, 20, 16].map((turns, i) => ({
            bucketStartMs: ts - (6 - i) * dayMs,
            label: `D-${6 - i}`,
            turns,
            artifacts: i % 2 === 0 ? 3 : 2,
            toolCalls: turns * 2,
            routes: i % 2 === 0 ? 4 : 3,
          })),
          byEngine: [
            { engine: 'claude', sessions: 5, turns: 48, toolCalls: 82, toolFailures: 4, errorSessions: 0 },
            { engine: 'codex', sessions: 4, turns: 36, toolCalls: 64, toolFailures: 3, errorSessions: 1 },
            { engine: 'agy', sessions: 3, turns: 22, toolCalls: 34, toolFailures: 2, errorSessions: 0 },
            { engine: 'dsh', sessions: 2, turns: 12, toolCalls: 16, toolFailures: 0, errorSessions: 0 },
          ],
          topRules: [
            {
              ruleId: 'rule-ci-watch',
              ruleName: isZh ? 'CI 失败分诊' : 'CI Failure Triage',
              triggers: 11,
              delivered: 9,
              failed: 2,
              dedupSkipped: 0,
              successRate: 81.8,
              lastStatus: 'failed',
              lastRoutedAt: ts - 2400_000,
            },
            {
              ruleId: 'rule-pr-review',
              ruleName: isZh ? 'PR 自动巡检' : 'PR Auto Review',
              triggers: 9,
              delivered: 8,
              failed: 0,
              dedupSkipped: 1,
              successRate: 100.0,
              lastStatus: 'delivered',
              lastRoutedAt: ts - 7200_000,
            },
            {
              ruleId: 'rule-dep-alert',
              ruleName: isZh ? '阻塞依赖提醒' : 'Blocked Dependency Watch',
              triggers: 4,
              delivered: 4,
              failed: 0,
              dedupSkipped: 0,
              successRate: 100.0,
              lastStatus: 'delivered',
              lastRoutedAt: ts - 18_000_000,
            },
          ],
          topTools: [
            { toolName: 'read_file', calls: 68, failures: 0, errorRate: 0.0 },
            { toolName: 'Bash', calls: 54, failures: 6, errorRate: 11.1 },
            { toolName: 'edit_file', calls: 32, failures: 1, errorRate: 3.1 },
            { toolName: 'canvas_deliver', calls: 24, failures: 0, errorRate: 0.0 },
            { toolName: 'search_grep', calls: 18, failures: 2, errorRate: 11.1 },
          ],
          window: {
            windowHours: 168,
            preset: '7d',
            granularity: 'day',
            sinceMs: ts - 7 * dayMs,
            untilMs: ts,
            canvasId: null,
          },
          generatedAt: ts,
        };
      };

      const default7d = buildWindow('7d');
      return [
        {
          topic: HUB_TOPICS.analyticsSummary,
          payload: {
            ...default7d,
            previewWindows: {
              '24h': buildWindow('24h'),
              '7d': default7d,
              '30d': buildWindow('30d'),
            },
          },
          ts,
          source: 'preview:hub_analytics',
        },
      ];
    }

    default:
      return [];
  }
}

/**
 * Generates a batch of synthesized demo Bus events for browser preview mode.
 * Never invoked under Tauri desktop transport.
 */
export function buildPreviewDemoBusEvents(
  ts = Date.now(),
  random: () => number = Math.random,
): BusEvent[] {
  const val = Math.floor(20 + random() * 75);
  const remainingSec = Math.floor(300 + random() * 1100);

  return [
    {
      topic: 'system.pulse',
      payload: { value: val, cpuPercent: val, status: val >= 80 ? 'error' : 'ok' },
      ts,
      source: 'preview:push',
    },
    {
      topic: 'system.metrics',
      payload: {
        service: 'Pulse Core',
        status: val >= 80 ? 'degraded' : 'healthy',
        latencyMs: Math.floor(4 + random() * 25),
      },
      ts,
      source: 'preview:push',
    },
    {
      topic: 'focus.timer',
      payload: {
        mode: val >= 75 ? 'break' : 'focus',
        label: val >= 75 ? 'Short Break' : 'Deep Work',
        remainingSec,
        totalSec: 25 * 60,
        cycle: 3,
      },
      ts,
      source: 'preview:push',
    },
    {
      topic: 'alerts.webhook',
      payload: {
        title: val >= 80 ? 'High Load Spike' : 'Release Build #42',
        detail: val >= 80 ? `CPU ${val}% spike` : 'macOS + Win green',
        severity: val >= 80 ? 'warning' : 'ok',
      },
      ts,
      source: 'preview:push',
    },
    {
      topic: 'ops.cockpit',
      payload: {
        cpuPercent: val,
        memoryUsedMb: 10240 + Math.round(val * 40),
        memoryTotalMb: 16384,
        latencyMs: Math.floor(8 + random() * 22),
        rps: 400 + val * 6,
      },
      ts,
      source: 'preview:push',
    },
    {
      topic: 'agent.tasks.push',
      payload: {
        engine: val >= 60 ? 'opencode' : 'claude',
        sessionId: 'preview-sim-1',
        status: val >= 55 ? 'waiting' : 'running',
        label: val >= 55 ? 'Approve simulated diff' : 'Running preview check',
        updatedAt: ts,
      },
      ts,
      source: 'preview:push',
    },
  ];
}
