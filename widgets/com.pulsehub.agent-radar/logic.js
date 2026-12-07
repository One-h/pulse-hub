const ENGINE_META = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'agy', name: 'AGY' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'dsh', name: 'DSH' },
];

function normalizeEngine(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'claude' || s === 'claude-code' || s === 'claude_code') return 'claude';
  if (s === 'codex' || s === 'codex-cli') return 'codex';
  if (s === 'agy' || s === 'antigravity') return 'agy';
  if (s === 'opencode' || s === 'open-code') return 'opencode';
  if (s === 'dsh' || s === 'deepseek-harness' || s === 'dsh-cli') return 'dsh';
  return null;
}

function normalizePushStatus(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'running' || s === 'busy' || s === 'streaming' || s === 'executing') return 'running';
  if (s === 'waiting' || s === 'awaiting_input' || s === 'approval' || s === 'permission') return 'waiting';
  if (s === 'idle' || s === 'ready') return 'idle';
  if (s === 'done' || s === 'completed' || s === 'finished' || s === 'stopped') return 'done';
  return null;
}

function engineDisplayName(id) {
  for (let i = 0; i < ENGINE_META.length; i++) {
    if (ENGINE_META[i].id === id) return ENGINE_META[i].name;
  }
  return id;
}

function formatClock(ts) {
  if (typeof ts !== 'number' || ts <= 0) return '—';
  const d = new Date(ts);
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function formatElapsed(sinceMs, nowMs) {
  if (typeof sinceMs !== 'number' || sinceMs <= 0) return '0s';
  const sec = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return min + 'm ' + String(remSec).padStart(2, '0') + 's';
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;
  return hrs + 'h ' + String(remMin).padStart(2, '0') + 'm';
}

const SAMPLE_WAITING_LABEL_MAP = {
  'approve bash test run': ['批准 Bash 测试执行', 'Approve Bash test run'],
  '批准 bash 测试执行': ['批准 Bash 测试执行', 'Approve Bash test run'],
  'review patch diff': ['审查补丁差异', 'Review patch diff'],
  '审查补丁差异': ['审查补丁差异', 'Review patch diff'],
};

function sanitizeLabel(raw, fallback, isZh) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  const alias = SAMPLE_WAITING_LABEL_MAP[cleaned.toLowerCase()];
  if (alias) return isZh ? alias[0] : alias[1];
  return cleaned.length > 48 ? cleaned.slice(0, 47) + '…' : cleaned;
}

function defaultEngineEntries() {
  return ENGINE_META.map((meta) => ({
    id: meta.id,
    name: meta.name,
    installed: false,
    running: 0,
    waiting: 0,
    activeProcesses: 0,
    status: 'not_installed',
    source: 'none',
    lastUpdated: 0,
  }));
}

function statusBadgeMeta(engine, isZh) {
  if (engine.waiting > 0 || engine.status === 'waiting') {
    return { text: isZh ? '待回复' : 'waiting', tone: 'warning', dot: 'warning' };
  }
  if (engine.running > 0 || engine.status === 'running') {
    return { text: isZh ? '执行中' : 'running', tone: 'accent', dot: 'running' };
  }
  if (engine.status === 'detected' || engine.activeProcesses > 0) {
    return { text: isZh ? '已检测到' : 'detected', tone: 'success', dot: 'ok' };
  }
  if (engine.installed || engine.status === 'idle') {
    return { text: isZh ? '空闲' : 'idle', tone: 'muted', dot: 'idle' };
  }
  if (engine.status === 'unknown') {
    return { text: isZh ? '未知' : 'unknown', tone: 'muted', dot: 'unknown' };
  }
  return { text: isZh ? '未安装' : 'offline', tone: 'muted', dot: 'offline' };
}

function cloneEngines(list) {
  if (!Array.isArray(list) || list.length === 0) return defaultEngineEntries();
  return list.map((item) => ({
    id: String(item.id || ''),
    name: String(item.name || engineDisplayName(String(item.id || ''))),
    installed: Boolean(item.installed),
    running: typeof item.running === 'number' ? item.running : 0,
    waiting: typeof item.waiting === 'number' ? item.waiting : 0,
    activeProcesses: typeof item.activeProcesses === 'number' ? item.activeProcesses : 0,
    status: typeof item.status === 'string' ? item.status : 'unknown',
    source: typeof item.source === 'string' ? item.source : 'none',
    lastUpdated: typeof item.lastUpdated === 'number' ? item.lastUpdated : 0,
  }));
}

function cloneWaitingItems(list, isZh) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === 'object' && typeof item.engine === 'string')
    .map((item) => ({
      engine: item.engine,
      engineName: item.engineName || engineDisplayName(item.engine),
      sessionId: typeof item.sessionId === 'string' ? item.sessionId : 'default',
      label: sanitizeLabel(item.label, item.engine + '-session', isZh),
      waitingSince: typeof item.waitingSince === 'number' ? item.waitingSince : 0,
    }));
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const safeEvent = event && typeof event === 'object' ? event : {};
  const payload =
    safeEvent.payload && typeof safeEvent.payload === 'object' ? safeEvent.payload : {};
  const cfg = config && typeof config === 'object' ? config : {};
  const nowMs = typeof safeEvent.ts === 'number' && safeEvent.ts > 0 ? safeEvent.ts : Date.now();
  const staleTtlSec =
    typeof cfg.staleTtlSec === 'number' && cfg.staleTtlSec >= 1 ? cfg.staleTtlSec : 300;
  const staleTtlMs = staleTtlSec * 1000;
  const showAllEngines = cfg.showAllEngines !== false;

  let baseEngines = cloneEngines(state?.baseEngines);
  let baseWaiting = cloneWaitingItems(state?.baseWaiting, isZh);
  let pushOverlay =
    state?.pushOverlay && typeof state.pushOverlay === 'object' ? { ...state.pushOverlay } : {};

  // Prune expired JS-side push entries
  const nextOverlay = {};
  for (const key of Object.keys(pushOverlay)) {
    const entry = pushOverlay[key];
    if (entry && typeof entry.updatedAt === 'number' && nowMs - entry.updatedAt <= staleTtlMs) {
      nextOverlay[key] = entry;
    }
  }
  pushOverlay = nextOverlay;

  if (safeEvent.topic === 'agent.tasks.status' && Array.isArray(payload.engines)) {
    baseEngines = cloneEngines(payload.engines);
    baseWaiting = cloneWaitingItems(payload.waitingItems, isZh);
    const snapTs = typeof payload.updatedAt === 'number' ? payload.updatedAt : nowMs;
    const retained = {};
    for (const key of Object.keys(pushOverlay)) {
      if (pushOverlay[key].updatedAt > snapTs) {
        retained[key] = pushOverlay[key];
      }
    }
    pushOverlay = retained;
  } else if (safeEvent.topic === 'agent.tasks.push') {
    const eng = normalizeEngine(payload.engine);
    const st = normalizePushStatus(payload.status);
    if (eng && st) {
      const sid =
        typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0
          ? payload.sessionId.trim().slice(0, 64)
          : 'default';
      const key = eng + ':' + sid;
      const rawUpdated =
        typeof payload.updatedAt === 'number' && payload.updatedAt > 0
          ? payload.updatedAt < 10000000000
            ? payload.updatedAt * 1000
            : payload.updatedAt
          : nowMs;
      const prevEntry = pushOverlay[key];
      const waitingSince =
        st === 'waiting'
          ? typeof payload.waitingSince === 'number' && payload.waitingSince > 0
            ? payload.waitingSince
            : prevEntry?.waitingSince || rawUpdated
          : 0;
      pushOverlay[key] = {
        engine: eng,
        sessionId: sid,
        status: st,
        label: sanitizeLabel(payload.label, eng + '-' + sid.slice(0, 8), isZh),
        updatedAt: rawUpdated,
        waitingSince,
      };
    }
  }

  // Merge base snapshot + any newer JS-side push overlay entries
  const overlayByEngine = {};
  const overlayWaiting = [];
  for (const key of Object.keys(pushOverlay)) {
    const item = pushOverlay[key];
    if (!overlayByEngine[item.engine]) {
      overlayByEngine[item.engine] = { running: 0, waiting: 0, lastUpdated: 0 };
    }
    overlayByEngine[item.engine].lastUpdated = Math.max(
      overlayByEngine[item.engine].lastUpdated,
      item.updatedAt,
    );
    if (item.status === 'running') {
      overlayByEngine[item.engine].running += 1;
    } else if (item.status === 'waiting') {
      overlayByEngine[item.engine].waiting += 1;
      overlayWaiting.push({
        engine: item.engine,
        engineName: engineDisplayName(item.engine),
        sessionId: item.sessionId,
        label: item.label,
        waitingSince: item.waitingSince || item.updatedAt,
      });
    }
  }

  const engines = baseEngines.map((eng) => {
    const extra = overlayByEngine[eng.id];
    if (!extra) return eng;
    const running = eng.running + extra.running;
    const waiting = eng.waiting + extra.waiting;
    const status = waiting > 0 ? 'waiting' : running > 0 ? 'running' : 'idle';
    return {
      ...eng,
      installed: true,
      running,
      waiting,
      status,
      source: eng.source === 'none' ? 'push' : 'hybrid',
      lastUpdated: Math.max(eng.lastUpdated, extra.lastUpdated),
    };
  });
  for (const engId of Object.keys(overlayByEngine)) {
    if (!engines.some((eng) => eng.id === engId)) {
      const extra = overlayByEngine[engId];
      const status = extra.waiting > 0 ? 'waiting' : extra.running > 0 ? 'running' : 'idle';
      engines.push({
        id: engId,
        name: engineDisplayName(engId),
        installed: true,
        running: extra.running,
        waiting: extra.waiting,
        activeProcesses: 0,
        status,
        source: 'push',
        lastUpdated: extra.lastUpdated,
      });
    }
  }

  const mergedWaitingMap = {};
  for (let i = 0; i < baseWaiting.length; i++) {
    const w = baseWaiting[i];
    mergedWaitingMap[w.engine + ':' + w.sessionId] = w;
  }
  for (let i = 0; i < overlayWaiting.length; i++) {
    const w = overlayWaiting[i];
    mergedWaitingMap[w.engine + ':' + w.sessionId] = w;
  }
  for (const key of Object.keys(pushOverlay)) {
    if (pushOverlay[key].status !== 'waiting') {
      delete mergedWaitingMap[key];
    }
  }
  const waitingItems = Object.values(mergedWaitingMap).sort(
    (a, b) => a.waitingSince - b.waitingSince,
  );

  let totalRunning = 0;
  let totalWaiting = 0;
  let activeEngines = 0;
  let installedEngines = 0;
  for (let i = 0; i < engines.length; i++) {
    const e = engines[i];
    totalRunning += e.running;
    totalWaiting += e.waiting;
    if (e.installed || e.activeProcesses > 0 || e.running > 0 || e.waiting > 0) {
      installedEngines += 1;
    }
    if (e.activeProcesses > 0 || e.running > 0 || e.waiting > 0) {
      activeEngines += 1;
    }
  }

  const prevHistory = Array.isArray(state?.history) ? state.history : [0];
  const activeTotal = totalRunning + totalWaiting;
  const nextHistory =
    safeEvent.source === 'ui:config' || safeEvent.source === 'ui:locale'
      ? prevHistory
      : prevHistory.concat([activeTotal]).slice(-12);

  const visibleEngines = showAllEngines
    ? engines
    : engines.filter((e) => e.installed || e.activeProcesses > 0 || e.running > 0 || e.waiting > 0);
  const displayEngines = visibleEngines.length > 0 ? visibleEngines : engines;

  const badge =
    totalWaiting > 0
      ? isZh
        ? totalWaiting + ' 待回复'
        : totalWaiting + ' waiting'
      : totalRunning > 0
        ? isZh
          ? totalRunning + ' 执行中'
          : totalRunning + ' running'
        : activeEngines > 0
          ? isZh
            ? '就绪'
            : 'ready'
          : isZh
            ? '空闲'
            : 'idle';
  const badgeTone =
    totalWaiting > 0
      ? 'warning'
      : totalRunning > 0
        ? 'accent'
        : activeEngines > 0
          ? 'success'
          : 'muted';

  const statusGridItems = displayEngines.map((e) => {
    const statusMeta = statusBadgeMeta(e, isZh);
    const detail =
      e.running > 0 || e.waiting > 0
        ? 'R:' + e.running + ' W:' + e.waiting
        : e.activeProcesses > 0
          ? (isZh ? '进程:' : 'proc:') + e.activeProcesses
          : statusMeta.text;
    return {
      label: e.name,
      status: statusMeta.dot,
      detail,
    };
  });

  const engineRows = displayEngines.map((e) => {
    const statusMeta = statusBadgeMeta(e, isZh);
    return {
      engine: e.name,
      running: { text: e.running, tone: e.running > 0 ? 'accent' : 'muted' },
      waiting: { text: e.waiting, tone: e.waiting > 0 ? 'warning' : 'muted' },
      status: { text: statusMeta.text, tone: statusMeta.tone, badge: true },
      updated: formatClock(e.lastUpdated),
    };
  });

  const waitingTabBlocks =
    waitingItems.length > 0
      ? [
          {
            type: 'table',
            id: 'waiting-tasks-table',
            compact: true,
            columns: [
              { key: 'engine', label: isZh ? '引擎' : 'Engine', align: 'left', width: '96px' },
              {
                key: 'label',
                label: isZh ? '等待任务 / 会话' : 'Waiting Task / Session',
                align: 'left',
              },
              { key: 'elapsed', label: isZh ? '已等待' : 'Elapsed', align: 'right', width: '72px' },
            ],
            rows: waitingItems.slice(0, 12).map((item) => ({
              engine: { text: item.engineName, tone: 'warning', badge: true },
              label: item.label,
              elapsed: {
                text: formatElapsed(item.waitingSince, nowMs),
                tone: 'warning',
              },
            })),
          },
        ]
      : [
          {
            type: 'markdown',
            id: 'waiting-empty-md',
            content: isZh
              ? '### 暂无待回复任务\n当前没有等待确认或人工回复的 Agent 会话。\n\n当外部终端 CLI 或 ACP 抽屉请求权限或等待回复时，任务会自动出现在此列表。'
              : '### No Waiting Tasks\nNo Agent sessions are currently blocked awaiting approval or input.\n\nWhen external CLI tools or the ACP drawer pause for confirmation, items appear here automatically.',
          },
        ];

  const hookGuideMd = isZh
    ? [
        '### Push Hook 实时接入',
        '在 Claude Code (`Stop` / `Notification`)、Codex notify、OpenCode 或 DSH 钩子中推送状态，可获得即时等待回复提醒：',
        '- **接口**：`POST http://127.0.0.1:4820/api/v1/push/agent.tasks.push`',
        '- **鉴权**：`Authorization: Bearer <local_token>`',
        '```json',
        '{',
        '  "engine": "claude",',
        '  "sessionId": "sess-1",',
        '  "status": "waiting",',
        '  "label": "Approve edit"',
        '}',
        '```',
        '支持状态：`running` · `waiting` · `idle` · `done`（默认过期时间 `' + staleTtlSec + 's`）',
      ].join('\n')
    : [
        '### Live Push Hook Integration',
        'Push status updates from Claude Code (`Stop` / `Notification`), Codex notify, OpenCode, or DSH hooks for instant waiting alerts:',
        '- **Endpoint**: `POST http://127.0.0.1:4820/api/v1/push/agent.tasks.push`',
        '- **Auth**: `Authorization: Bearer <local_token>`',
        '```json',
        '{',
        '  "engine": "claude",',
        '  "sessionId": "sess-1",',
        '  "status": "waiting",',
        '  "label": "Approve edit"',
        '}',
        '```',
        'Supported statuses: `running` · `waiting` · `idle` · `done` (default TTL `' +
          staleTtlSec +
          's`)',
      ].join('\n');

  const overrides = {
    overrideBg: payload.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: payload.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: payload.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
    overrideText: payload.overrideText ?? cfg.overrideText ?? state?.overrideText ?? null,
  };

  return {
    title: isZh ? '本地 AI Agent 任务雷达' : 'Local AI Agent Monitor',
    subtitle: 'Claude Code · Codex · AGY · OpenCode · DSH',
    badge,
    badgeTone,
    footer: (isZh ? '更新于 ' : 'Updated ') + formatClock(nowMs),
    history: nextHistory,
    baseEngines,
    baseWaiting,
    pushOverlay,
    totalRunning,
    totalWaiting,
    activeEngines,
    installedEngines,
    engines,
    waitingItems,
    blocks: [
      {
        type: 'row',
        id: 'agent-kpi-row',
        gap: 'sm',
        children: [
          {
            type: 'kpi',
            id: 'kpi-running',
            label: isZh ? '执行中' : 'Running',
            value: totalRunning,
            unit: isZh ? '项' : 'tasks',
            tone: totalRunning > 0 ? 'accent' : 'muted',
            hint: totalRunning > 0
              ? isZh
                ? '正在执行会话'
                : 'Active turns'
              : isZh
                ? '暂无运行中任务'
                : 'No active turns',
          },
          {
            type: 'kpi',
            id: 'kpi-waiting',
            label: isZh ? '待回复' : 'Waiting',
            value: totalWaiting,
            unit: isZh ? '项' : 'tasks',
            tone: totalWaiting > 0 ? 'warning' : 'success',
            hint: totalWaiting > 0
              ? isZh
                ? '需要人工介入'
                : 'Needs reply'
              : isZh
                ? '全部就绪'
                : 'All clear',
          },
          {
            type: 'kpi',
            id: 'kpi-active-engines',
            label: isZh ? '在线引擎' : 'Active Engines',
            value: activeEngines,
            unit: '/ ' + installedEngines,
            tone: activeEngines > 0 ? 'success' : 'muted',
            hint: isZh ? installedEngines + ' 个已安装' : installedEngines + ' installed',
          },
        ],
      },
      {
        type: 'tabs',
        id: 'agent-monitor-tabs',
        defaultTab: 'overview',
        tabs: [
          {
            id: 'overview',
            label: isZh ? '总览' : 'Overview',
            badge: String(activeTotal),
            blocks: [
              {
                type: 'status_grid',
                id: 'agent-status-grid',
                columns: 2,
                items: statusGridItems,
              },
              {
                type: 'table',
                id: 'agent-engine-table',
                compact: true,
                columns: [
                  { key: 'engine', label: isZh ? '引擎' : 'Engine', align: 'left' },
                  { key: 'running', label: isZh ? '执行中' : 'Running', align: 'right', width: '54px' },
                  { key: 'waiting', label: isZh ? '待回复' : 'Waiting', align: 'right', width: '54px' },
                  { key: 'status', label: isZh ? '状态' : 'Status', align: 'center', width: '78px' },
                  { key: 'updated', label: isZh ? '更新' : 'Updated', align: 'right', width: '68px' },
                ],
                rows: engineRows,
              },
              {
                type: 'sparkline',
                id: 'agent-activity-sparkline',
                label: isZh ? '活跃任务趋势' : 'Active Task Trend (Running + Waiting)',
                variant: 'area',
                values: nextHistory,
                valueLabel: isZh ? activeTotal + ' 项活跃' : activeTotal + ' active',
                tone: totalWaiting > 0 ? 'warning' : 'accent',
                min: 0,
                height: 28,
              },
            ],
          },
          {
            id: 'waiting',
            label: isZh ? '待回复' : 'Waiting',
            badge: String(waitingItems.length),
            blocks: waitingTabBlocks,
          },
          {
            id: 'hooks',
            label: isZh ? '接入说明' : 'Hooks',
            blocks: [
              {
                type: 'markdown',
                id: 'agent-hooks-md',
                content: hookGuideMd,
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const showAll = config?.showAllEngines !== false;
  const rawEngines = Array.isArray(state?.engines) ? state.engines : defaultEngineEntries();
  const engines = rawEngines
    .filter((e) => e && typeof e === 'object')
    .filter(
      (e) =>
        showAll ||
        Boolean(e.installed) ||
        Number(e.running || 0) > 0 ||
        Number(e.waiting || 0) > 0,
    )
    .map((e) => ({
      id: String(e.id || ''),
      name: String(e.name || engineDisplayName(String(e.id || ''))),
      installed: Boolean(e.installed),
      running: typeof e.running === 'number' ? e.running : 0,
      waiting: typeof e.waiting === 'number' ? e.waiting : 0,
      activeProcesses: typeof e.activeProcesses === 'number' ? e.activeProcesses : 0,
      status: typeof e.status === 'string' ? e.status : 'unknown',
      source: typeof e.source === 'string' ? e.source : 'none',
      lastUpdated: typeof e.lastUpdated === 'number' ? e.lastUpdated : 0,
    }));
  const waitingItems = (Array.isArray(state?.waitingItems) ? state.waitingItems : [])
    .filter((w) => w && typeof w === 'object')
    .map((w) => ({
      engine: String(w.engine || ''),
      sessionId: String(w.sessionId || ''),
      title: String(w.title || ''),
      prompt: String(w.prompt || ''),
      sinceMs: typeof w.sinceMs === 'number' ? w.sinceMs : 0,
    }));
  return {
    status: typeof state?.badge === 'string' ? state.badge : 'idle',
    totalRunning:
      typeof state?.totalRunning === 'number'
        ? state.totalRunning
        : engines.reduce((acc, e) => acc + e.running, 0),
    totalWaiting:
      typeof state?.totalWaiting === 'number'
        ? state.totalWaiting
        : engines.reduce((acc, e) => acc + e.waiting, 0),
    activeEngines:
      typeof state?.activeEngines === 'number'
        ? state.activeEngines
        : engines.filter((e) => e.running > 0 || e.waiting > 0 || e.status === 'detected').length,
    installedEngines:
      typeof state?.installedEngines === 'number'
        ? state.installedEngines
        : engines.filter((e) => e.installed).length,
    engines,
    waitingItems,
  };
}
