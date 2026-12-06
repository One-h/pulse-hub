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

export function onEvent(event, state = {}, config = {}) {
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
  let focusMode = typeof state?.focusMode === 'string' ? state.focusMode : 'Deep Work';
  let openTasks = typeof state?.openTasks === 'number' ? state.openTasks : 4;
  let doneTasks = typeof state?.doneTasks === 'number' ? state.doneTasks : 5;
  let latestSnippet =
    typeof state?.latestSnippet === 'string'
      ? state.latestSnippet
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

  const prevLogs = Array.isArray(state?.logs)
    ? state.logs
    : [
        { time: '09:30:00', level: 'info', message: '早会待办与焦点状态已同步' },
        { time: '11:15:24', level: 'ok', message: '工作区界面巡检与回归通过' },
        { time: '14:20:10', level: 'info', message: '已接入系统负载与专注计时更新' },
      ];
  let nextLogs = prevLogs;

  if (event?.source !== 'ui:config') {
    if (event?.topic === 'system.pulse') {
      const nextCpu = Number(p.cpuPercent ?? p.value);
      if (Number.isFinite(nextCpu)) {
        cpu = Number(nextCpu.toFixed(1));
      }
      nextLogs = prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: cpu >= 80 ? 'warn' : 'info',
            message: `CPU 负载更新 · ${cpu}%`,
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'focus.timer') {
      const remainingSec = typeof p.remainingSec === 'number' ? p.remainingSec : 1200;
      const totalSec = typeof p.totalSec === 'number' && p.totalSec > 0 ? p.totalSec : 1500;
      const elapsedMin = Math.max(5, Math.round((totalSec - remainingSec) / 60));
      focusMode = typeof p.label === 'string' ? p.label : 'Deep Work';
      focusMin = Math.min(focusTargetMin, Math.max(focusMin, 68 + elapsedMin));
      nextCadence = prevCadence.slice(0, -1).concat([Math.min(100, Math.round((focusMin / focusTargetMin) * 100))]);
      nextLogs = prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            message: `专注计时 · ${focusMode} (${focusMin}/${focusTargetMin}m)`,
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'notes.updated') {
      if (typeof p.snippet === 'string' && p.snippet.trim()) {
        latestSnippet = p.snippet.trim();
      }
      nextLogs = prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'info',
            message: `便签同步 · ${typeof p.title === 'string' ? p.title : '便签已更新'}`,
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
      nextLogs = prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            message: 'briefing.standup · AI 站会播报已生成',
          },
        ])
        .slice(-8);
    } else if (event?.topic === 'kanban.updated') {
      const counts = p.counts && typeof p.counts === 'object' ? p.counts : null;
      if (counts) {
        openTasks = Number(counts.todo || 0) + Number(counts.doing || 0);
        doneTasks = Number(counts.done || 0);
      }
      nextLogs = prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: 'ok',
            message: `看板同步 · ${p.action || '状态更新'} (${openTasks} 待办)`,
          },
        ])
        .slice(-8);
    }
  }

  const checkedMap = {};
  collectChecklistChecked(state?.blocks, checkedMap);

  const checklistItems = [
    {
      id: 'db-pr-review',
      label: '跟进待审核变更与基础检查',
      checked: checkedMap['db-pr-review'] ?? true,
      meta: '已完成',
      tone: 'success',
    },
    {
      id: 'db-pointer-qa',
      label: '确认图表悬停与拖拽筛选交互',
      checked: checkedMap['db-pointer-qa'] ?? true,
      meta: '已验证',
      tone: 'accent',
    },
    {
      id: 'db-sandbox-qa',
      label: '检查四套主题切换后的显示对比度',
      checked: checkedMap['db-sandbox-qa'] ?? false,
      meta: '待复查',
      tone: 'warning',
    },
    {
      id: 'db-evidence',
      label: '整理今日关键成果与截图记录',
      checked: checkedMap['db-evidence'] ?? false,
      meta: '进行中',
      tone: 'muted',
    },
  ];
  const checkedCount = checklistItems.filter((item) => item.checked).length;

  const highLoad = cpu >= 80;
  const badge = highLoad ? 'high load' : 'on track';
  const badgeTone = highLoad ? 'warning' : 'success';

  const overrides = {
    overrideBg: p.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
  };

  return {
    title: 'Daily Dev Briefing',
    subtitle: `${engineerName} · ${focusMode}`,
    badge,
    badgeTone,
    cpu,
    focusMin,
    focusMode,
    openTasks,
    doneTasks,
    latestSnippet,
    ...(standupDraft ? { standupDraft } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    cadence: nextCadence,
    logs: nextLogs,
    footer: `已同步 · ${formatClock(event?.ts)}`,
    blocks: [
      {
        type: 'row',
        id: 'briefing-kpi-row',
        gap: 'sm',
        children: [
          {
            type: 'kpi',
            id: 'kpi-focus',
            label: 'Focus Time',
            value: focusMin,
            unit: 'm',
            delta: '+18m',
            deltaTone: 'success',
            tone: 'accent',
          },
          {
            type: 'kpi',
            id: 'kpi-tasks',
            label: 'Active Queue',
            value: openTasks,
            unit: 'tasks',
            delta: `${doneTasks} done`,
            deltaTone: 'success',
          },
          {
            type: 'kpi',
            id: 'kpi-cpu',
            label: 'Host CPU',
            value: cpu,
            unit: '%',
            delta: highLoad ? 'spike' : 'nominal',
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
            label: '7-Slot Focus Cadence',
            variant: 'bar',
            values: nextCadence,
            valueLabel: `${nextCadence[nextCadence.length - 1]}%`,
            tone: 'accent',
            height: 36,
          },
          {
            type: 'progress',
            id: 'briefing-focus-goal',
            label: 'Daily Focus Goal',
            value: focusMin,
            max: focusTargetMin,
            detail: `${focusMin} / ${focusTargetMin}m`,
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
            label: 'Overview',
            badge: String(openTasks),
            blocks: [
              {
                type: 'status_grid',
                id: 'briefing-status-grid',
                label: 'Workspace Engines',
                columns: 2,
                items: [
                  { label: '动态图表', status: 'ok', detail: '交互正常' },
                  { label: '互动工具', status: 'ok', detail: '安全隔离' },
                  { label: '数据面板', status: 'ok', detail: '运行稳定' },
                  { label: '实时同步', status: highLoad ? 'warning' : 'ok', detail: `${cpu}% CPU` },
                ],
              },
              {
                type: 'table',
                id: 'briefing-pr-table',
                label: 'Upcoming Tasks & PRs',
                compact: true,
                columns: [
                  { key: 'item', label: 'Item', align: 'left' },
                  { key: 'stage', label: 'Stage', align: 'center', width: '82px' },
                  { key: 'owner', label: 'Scope', align: 'right', width: '78px' },
                ],
                rows: [
                  {
                    item: 'PR #55 · Showcase Widgets',
                    stage: { text: 'in review', tone: 'accent', badge: true },
                    owner: 'widgets/*',
                  },
                  {
                    item: 'Pointer Scrubber Regression',
                    stage: { text: 'passed', tone: 'success', badge: true },
                    owner: 'QA',
                  },
                  {
                    item: '看板联动同步',
                    stage: { text: `${openTasks} open`, tone: 'warning', badge: true },
                    owner: '看板',
                  },
                ],
              },
            ],
          },
          {
            id: 'checklist',
            label: 'Checklist',
            badge: `${checkedCount}/${checklistItems.length}`,
            blocks: [
              {
                type: 'checklist',
                id: 'briefing-checklist',
                label: 'Today Ship Checklist',
                items: checklistItems,
              },
              {
                type: 'log',
                id: 'briefing-bus-log',
                label: '今日动态流水',
                maxHeight: 92,
                entries: nextLogs,
              },
            ],
          },
          {
            id: 'notes',
            label: 'Notes',
            blocks: [
              {
                type: 'markdown',
                id: 'briefing-markdown',
                content: [
                  '### 今日工作笔记',
                  `- **最新便签**: ${latestSnippet}`,
                  '> 画布支持多种主题无缝切换，并始终保持轻量低功耗。',
                  '```text',
                  '⌘K 打开 AI 助手 · ⌘, 打开设置面板',
                  '```',
                  'Reference: [Pulse Hub Repo](https://github.com/One-h/pulse-hub)',
                ].join('\n'),
              },
              {
                type: 'image',
                id: 'briefing-waveform',
                src: BRIEFING_BANNER_PNG,
                alt: 'Daily telemetry pulse strip',
                caption: 'Zero-network inline PNG snapshot',
                height: 34,
                fit: 'cover',
              },
            ],
          },
          ...(standupDraft.trim()
            ? [
                {
                  id: 'standup',
                  label: 'AI 站会',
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
