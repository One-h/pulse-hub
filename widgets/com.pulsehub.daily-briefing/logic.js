const BRIEFING_BANNER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAAAcCAYAAADmx7QjAAABF0lEQVR4nO2Suw0CMRAFtwYkUgJCaqEkSqBgMogIQId/eP3WvgkmsWRpR2/scDw9AVSY+gDYNwQIUggQpBAgSCFAkEKAIIUAQUq4AG/3RxL1ffikfWqdQgRYIjXTeKv5tDqFD7B1qKjDrebTyylcgKljz5frT6KOlhugxSeyU8+NhgbYIlQrGmWoWZ1G+9goyV5SUUbrOVSJ02o+byfzlvSSUoXoOZQqRKWPeUmOHGrEaJF8PJ28fb6drLekaiiv4VbzieL0EWBOMiea+jd6qFKflFPuX1SnGTeyrcfcAKUoxfCZw2czwH9E1UIew6nvXtknGWCNqFqk93jq+/biUxQggBcECFIIEKQQIEghQJBCgCCFAEHKC3doAK90+DrCAAAAAElFTkSuQmCC';

function formatClock(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function collectChecklistChecked(blocks, map) {
  if (!Array.isArray(blocks)) return;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'checklist' && Array.isArray(b.items)) {
      for (let j = 0; j < b.items.length; j++) {
        const item = b.items[j];
        if (item && typeof item.id === 'string') {
          map[item.id] = Boolean(item.checked);
        }
      }
    } else if ((b.type === 'row' || b.type === 'grid') && Array.isArray(b.children)) {
      collectChecklistChecked(b.children, map);
    } else if (b.type === 'tabs' && Array.isArray(b.tabs)) {
      for (let k = 0; k < b.tabs.length; k++) {
        const t = b.tabs[k];
        if (t && Array.isArray(t.blocks)) {
          collectChecklistChecked(t.blocks, map);
        }
      }
    }
  }
}

const FOCUS_MODE_MAP = {
  'deep work': ['深度专注', 'Deep Work'],
  '深度专注': ['深度专注', 'Deep Work'],
  'short break': ['短休放松', 'Short Break'],
  '短休放松': ['短休放松', 'Short Break'],
  'rest & recharge': ['休息充能', 'Rest & Recharge'],
  '休息充能': ['休息充能', 'Rest & Recharge'],
};

function localizeFocusMode(raw, isZh) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return isZh ? '深度专注' : 'Deep Work';
  }
  const pair = FOCUS_MODE_MAP[raw.trim().toLowerCase()];
  return pair ? (isZh ? pair[0] : pair[1]) : raw.trim();
}

const SEED_RAW_LOGS = [
  { time: '09:30:00', level: 'info', kind: 'seed-standup' },
  { time: '11:15:24', level: 'ok', kind: 'seed-pr' },
  { time: '14:20:10', level: 'info', kind: 'seed-sub' },
];

function formatBriefingLogEntry(entry, isZh) {
  if (!entry || typeof entry !== 'object') return { time: '', level: 'info', message: '' };
  let message = typeof entry.message === 'string' ? entry.message : '';
  switch (entry.kind) {
    case 'seed-standup':
      message = isZh ? '早会待办与焦点状态已同步' : 'Standup todos & focus status synced';
      break;
    case 'seed-pr':
      message = isZh ? '工作区界面巡检与回归通过' : 'Workspace UI inspection & regression passed';
      break;
    case 'seed-sub':
      message = isZh
        ? '已接入系统负载与专注计时更新'
        : 'Connected system load & focus timer updates';
      break;
    case 'cpu':
      message = isZh ? `CPU 负载更新 · ${entry.cpu}%` : `CPU Load Update · ${entry.cpu}%`;
      break;
    case 'focus':
      message = `${isZh ? '专注计时' : 'Focus Timer'} · ${localizeFocusMode(entry.focusMode, isZh)} (${entry.focusMin}/${entry.focusTargetMin}${isZh ? ' 分钟' : 'm'})`;
      break;
    case 'notes': {
      const noteTitle =
        typeof entry.title === 'string' && entry.title.trim()
          ? entry.title.trim()
          : isZh
            ? '便签已更新'
            : 'Note updated';
      message = `${isZh ? '便签同步' : 'Note Sync'} · ${noteTitle}`;
      break;
    }
    case 'kanban':
      message = isZh
        ? `看板同步 · ${entry.action || '状态更新'} (${entry.openTasks} 待办)`
        : `Kanban Sync · ${entry.action || 'status'} (${entry.openTasks} active)`;
      break;
    case 'standup':
      message = isZh ? 'AI 站会播报已生成' : 'AI Standup briefing generated';
      break;
    default:
      break;
  }
  return {
    time: entry.time,
    level: entry.level,
    message,
  };
}

export function onEvent(event, state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event?.payload && typeof event.payload === 'object' ? event.payload : {};
  const cfg = config && typeof config === 'object' ? config : {};

  const engineerName =
    typeof cfg.engineerName === 'string' && cfg.engineerName.trim()
      ? cfg.engineerName.trim()
      : 'Pulse Team';
  const focusTargetMin =
    typeof cfg.focusTargetMin === 'number' && Number.isFinite(cfg.focusTargetMin)
      ? Math.max(15, Math.min(480, Math.round(cfg.focusTargetMin)))
      : 120;

  let cpu = typeof state?.cpu === 'number' ? state.cpu : 28.4;
  let focusMin = typeof state?.focusMin === 'number' ? state.focusMin : 86;
  let focusModeRaw = typeof state?.focusModeRaw === 'string' ? state.focusModeRaw : state?.focusMode || 'Deep Work';
  let openTasks = typeof state?.openTasks === 'number' ? state.openTasks : 4;
  let doneTasks = typeof state?.doneTasks === 'number' ? state.doneTasks : 5;
  let hasCustomSnippet = Boolean(state?.hasCustomSnippet);
  let latestSnippet = hasCustomSnippet && typeof state?.latestSnippet === 'string'
    ? state.latestSnippet
    : isZh
      ? '在提交 PR 前运行 `pnpm schema:check` 并采集多主题视觉证据。'
      : 'Run `pnpm schema:check` and capture multi-theme UI evidence before PR.';
  let standupDraft = typeof state?.standupDraft === 'string' ? state.standupDraft : '';
  let activateStandupTab = false;
  if (event?.source === 'ui:ai_action' && standupDraft.trim()) {
    activateStandupTab = true;
  }

  const prevCadence = Array.isArray(state?.cadence)
    ? state.cadence
    : [48, 62, 54, 78, 84, 72, 86];
  let nextCadence = prevCadence;

  let rawLogs = Array.isArray(state?.rawLogs) && state.rawLogs.length > 0 ? state.rawLogs : SEED_RAW_LOGS;

  if (event?.source !== 'ui:config' && event?.source !== 'ui:locale') {
    if (event?.topic === 'system.pulse') {
      const nextCpu = Number(p.cpuPercent ?? p.value);
      if (Number.isFinite(nextCpu)) {
        cpu = Number(nextCpu.toFixed(1));
      }
      rawLogs = rawLogs
        .concat([{ time: formatClock(event.ts), level: cpu >= 80 ? 'warn' : 'info', kind: 'cpu', cpu }])
        .slice(-8);
    } else if (event?.topic === 'focus.timer') {
      const remainingSec = typeof p.remainingSec === 'number' ? p.remainingSec : 1200;
      const totalSec = typeof p.totalSec === 'number' && p.totalSec > 0 ? p.totalSec : 1500;
      const elapsedMin = Math.max(5, Math.round((totalSec - remainingSec) / 60));
      focusModeRaw = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : focusModeRaw;
      focusMin = Math.min(focusTargetMin, Math.max(focusMin, 68 + elapsedMin));
      nextCadence = prevCadence.slice(0, -1).concat([Math.min(100, Math.round((focusMin / focusTargetMin) * 100))]);
      rawLogs = rawLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            kind: 'focus',
            focusMode: focusModeRaw,
            focusMin,
            focusTargetMin,
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'notes.updated') {
      if (typeof p.snippet === 'string' && p.snippet.trim()) {
        latestSnippet = p.snippet.trim();
        hasCustomSnippet = true;
      }
      rawLogs = rawLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'info',
            kind: 'notes',
            title: typeof p.title === 'string' ? p.title : '',
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'briefing.standup') {
      const nextDraft =
        typeof p.text === 'string' && p.text.trim()
          ? p.text.trim()
          : typeof p.result === 'string' && p.result.trim()
            ? p.result.trim()
            : '';
      if (nextDraft) {
        standupDraft = nextDraft;
        activateStandupTab = true;
      }
      rawLogs = rawLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            kind: 'standup',
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'kanban.updated') {
      const counts = p.counts && typeof p.counts === 'object' ? p.counts : null;
      if (counts) {
        openTasks = Number(counts.todo || 0) + Number(counts.doing || 0);
        doneTasks = Number(counts.done || 0);
      }
      rawLogs = rawLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            kind: 'kanban',
            action: typeof p.action === 'string' ? p.action : 'board',
            openTasks,
          },
        ])
        .slice(-8);
    }
  }

  const focusMode = localizeFocusMode(focusModeRaw, isZh);
  const nextLogs = rawLogs.map((entry) => formatBriefingLogEntry(entry, isZh));

  const checkedMap = {};
  collectChecklistChecked(state?.blocks, checkedMap);

  const checklistItems = [
    {
      id: 'db-pr-review',
      label: isZh ? '跟进待审核变更与基础检查' : 'Review pending changes & basic checks',
      checked: checkedMap['db-pr-review'] ?? true,
      meta: isZh ? '已完成' : 'Done',
      tone: 'success',
    },
    {
      id: 'db-pointer-qa',
      label: isZh ? '确认图表悬停与拖拽筛选交互' : 'Verify chart hover & drag scrubbers',
      checked: checkedMap['db-pointer-qa'] ?? true,
      meta: isZh ? '已验证' : 'Verified',
      tone: 'accent',
    },
    {
      id: 'db-sandbox-qa',
      label: isZh ? '检查四套主题切换后的显示对比度' : 'Check display contrast across 4 themes',
      checked: checkedMap['db-sandbox-qa'] ?? false,
      meta: isZh ? '待复查' : 'Needs review',
      tone: 'warning',
    },
    {
      id: 'db-evidence',
      label: isZh ? '整理今日关键成果与截图记录' : 'Organize key highlights & screenshots',
      checked: checkedMap['db-evidence'] ?? false,
      meta: isZh ? '进行中' : 'In progress',
      tone: 'muted',
    },
  ];
  const checkedCount = checklistItems.filter((item) => item.checked).length;

  const highLoad = cpu >= 80;
  const badge = highLoad ? (isZh ? '高负载' : 'high load') : isZh ? '进度正常' : 'on track';
  const badgeTone = highLoad ? 'warning' : 'success';

  const overrides = {
    overrideBg: p.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
  };

  return {
    title: isZh ? '每日研发简报' : 'Daily Dev Briefing',
    subtitle: `${engineerName} · ${focusMode}`,
    badge,
    badgeTone,
    cpu,
    focusMin,
    focusMode,
    focusModeRaw,
    openTasks,
    doneTasks,
    latestSnippet,
    hasCustomSnippet,
    ...(standupDraft ? { standupDraft } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    cadence: nextCadence,
    logs: nextLogs,
    rawLogs,
    footer: `${isZh ? '已同步 · ' : 'Synced · '}${formatClock(event?.ts)}`,
    blocks: [
      {
        type: 'row',
        id: 'briefing-kpi-row',
        gap: 'sm',
        children: [
          {
            type: 'kpi',
            id: 'kpi-focus',
            label: isZh ? '今日专注' : 'Focus Time',
            value: focusMin,
            unit: isZh ? '分钟' : 'm',
            delta: isZh ? '+18 分钟' : '+18m',
            deltaTone: 'success',
            tone: 'accent',
          },
          {
            type: 'kpi',
            id: 'kpi-tasks',
            label: isZh ? '活跃任务' : 'Active Queue',
            value: openTasks,
            unit: isZh ? '项' : 'tasks',
            delta: isZh ? `${doneTasks} 项已完成` : `${doneTasks} done`,
            deltaTone: 'success',
          },
          {
            type: 'kpi',
            id: 'kpi-cpu',
            label: isZh ? '主机 CPU' : 'Host CPU',
            value: cpu,
            unit: '%',
            delta: highLoad ? (isZh ? '负载升高' : 'spike') : isZh ? '正常' : 'nominal',
            deltaTone: highLoad ? 'warning' : 'success',
            tone: highLoad ? 'warning' : 'success',
          },
        ],
      },
      {
        type: 'grid',
        id: 'briefing-pulse-grid',
        columns: 2,
        gap: 'sm',
        children: [
          {
            type: 'sparkline',
            id: 'briefing-cadence-spark',
            label: isZh ? '7 时段专注节奏' : '7-Slot Focus Cadence',
            variant: 'bar',
            values: nextCadence,
            valueLabel: `${nextCadence[nextCadence.length - 1]}%`,
            tone: 'accent',
            height: 36,
          },
          {
            type: 'progress',
            id: 'briefing-focus-goal',
            label: isZh ? '每日专注目标' : 'Daily Focus Goal',
            value: focusMin,
            max: focusTargetMin,
            detail: `${focusMin} / ${focusTargetMin}${isZh ? ' 分钟' : 'm'}`,
            tone: focusMin >= focusTargetMin ? 'success' : 'accent',
          },
        ],
      },
      {
        type: 'tabs',
        id: 'briefing-tabs',
        defaultTab: 'overview',
        ...(activateStandupTab && standupDraft.trim() ? { activeTab: 'standup' } : {}),
        tabs: [
          {
            id: 'overview',
            label: isZh ? '总览' : 'Overview',
            badge: String(openTasks),
            blocks: [
              {
                type: 'status_grid',
                id: 'briefing-status-grid',
                label: isZh ? '工作区引擎' : 'Workspace Engines',
                columns: 2,
                items: [
                  { label: isZh ? '动态图表' : 'Dynamic Charts', status: 'ok', detail: isZh ? '交互正常' : 'Interactive' },
                  { label: isZh ? '互动工具' : 'Interactive Tools', status: 'ok', detail: isZh ? '安全隔离' : 'Isolated' },
                  { label: isZh ? '数据面板' : 'Data Panels', status: 'ok', detail: isZh ? '运行稳定' : 'Stable' },
                  { label: isZh ? '实时同步' : 'Live Sync', status: highLoad ? 'warning' : 'ok', detail: `${cpu}% CPU` },
                ],
              },
              {
                type: 'table',
                id: 'briefing-pr-table',
                label: isZh ? '待办任务与 PR' : 'Upcoming Tasks & PRs',
                compact: true,
                columns: [
                  { key: 'item', label: isZh ? '事项' : 'Item', align: 'left' },
                  { key: 'stage', label: isZh ? '阶段' : 'Stage', align: 'center', width: '82px' },
                  { key: 'owner', label: isZh ? '范围' : 'Scope', align: 'right', width: '78px' },
                ],
                rows: [
                  {
                    item: isZh ? 'PR #55 · 组件展厅' : 'PR #55 · Showcase Widgets',
                    stage: { text: isZh ? '评审中' : 'in review', tone: 'accent', badge: true },
                    owner: 'widgets/*',
                  },
                  {
                    item: isZh ? '指针交互回归测试' : 'Pointer Scrubber Regression',
                    stage: { text: isZh ? '已通过' : 'Passed', tone: 'success', badge: true },
                    owner: 'QA',
                  },
                  {
                    item: isZh ? '看板联动同步' : 'Kanban Sync',
                    stage: {
                      text: isZh ? `${openTasks} 项待办` : `${openTasks} open`,
                      tone: 'warning',
                      badge: true,
                    },
                    owner: isZh ? '看板' : 'Kanban',
                  },
                ],
              },
            ],
          },
          {
            id: 'checklist',
            label: isZh ? '检查清单' : 'Checklist',
            badge: `${checkedCount}/${checklistItems.length}`,
            blocks: [
              {
                type: 'checklist',
                id: 'briefing-checklist',
                label: isZh ? '今日发布检查清单' : 'Today Ship Checklist',
                items: checklistItems,
              },
              {
                type: 'log',
                id: 'briefing-bus-log',
                label: isZh ? '今日动态流水' : 'Daily Activity Feed',
                maxHeight: 92,
                entries: nextLogs,
              },
            ],
          },
          {
            id: 'notes',
            label: isZh ? '随记' : 'Notes',
            blocks: [
              {
                type: 'markdown',
                id: 'briefing-markdown',
                content: isZh
                  ? [
                      '### 今日工作笔记',
                      `- **最新便签**: ${latestSnippet}`,
                      '> 画布支持多种主题无缝切换，并始终保持轻量低功耗。',
                      '```text',
                      '⌘K 打开 AI 助手 · ⌘, 打开设置面板',
                      '```',
                      '参考仓库: [Pulse Hub](https://github.com/One-h/pulse-hub)',
                    ].join('\n')
                  : [
                      '### Daily Notes',
                      `- **Latest Note**: ${latestSnippet}`,
                      '> Seamlessly switches across themes while staying lightweight and low-power.',
                      '```text',
                      '⌘K Open AI Assistant · ⌘, Open Settings',
                      '```',
                      'Reference: [Pulse Hub Repo](https://github.com/One-h/pulse-hub)',
                    ].join('\n'),
              },
              {
                type: 'image',
                id: 'briefing-waveform',
                src: BRIEFING_BANNER_PNG,
                alt: 'Daily telemetry pulse strip',
                caption: isZh ? '零网络内嵌 PNG 波形快照' : 'Zero-network inline PNG snapshot',
                height: 34,
                fit: 'cover',
              },
            ],
          },
          ...(standupDraft.trim()
            ? [
                {
                  id: 'standup',
                  label: isZh ? 'AI 站会' : 'AI Standup',
                  badge: 'AI',
                  blocks: [
                    {
                      type: 'markdown',
                      id: 'briefing-standup-md',
                      content: standupDraft,
                    },
                  ],
                },
              ]
            : []),
        ],
      },
    ],
    ...overrides,
  };
}
