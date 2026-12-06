const SEED_TASK_MAP = {
  'kb-1': {
    stage: 'done',
    priority: 'P0',
    tag: 'Canvas',
    'zh-CN': '指针拖拽回溯测试',
    'en-US': 'Pointer drag scrubber tests',
  },
  'kb-2': {
    stage: 'doing',
    priority: 'P1',
    tag: 'Sandbox',
    'zh-CN': 'Markdown 便签预览',
    'en-US': 'Markdown scratchpad preview',
  },
  'kb-3': {
    stage: 'doing',
    priority: 'P1',
    tag: 'Schema',
    'zh-CN': '每日简报 SchemaCard',
    'en-US': 'Daily briefing SchemaCard',
  },
  'kb-4': {
    stage: 'todo',
    priority: 'P0',
    tag: 'QA',
    'zh-CN': '采集多主题视觉证据',
    'en-US': 'Capture multi-theme evidence',
  },
  'kb-5': {
    stage: 'todo',
    priority: 'P2',
    tag: 'CI',
    'zh-CN': '执行 cargo clippy 与测试',
    'en-US': 'Run cargo clippy & vitest',
  },
};

function buildDefaultTasks(isZh) {
  const key = isZh ? 'zh-CN' : 'en-US';
  return ['kb-1', 'kb-2', 'kb-3', 'kb-4', 'kb-5'].map((id) => ({
    id,
    title: SEED_TASK_MAP[id][key],
    stage: SEED_TASK_MAP[id].stage,
    priority: SEED_TASK_MAP[id].priority,
    tag: SEED_TASK_MAP[id].tag,
  }));
}

function localizeTasks(rawTasks, isZh) {
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    return buildDefaultTasks(isZh);
  }
  const key = isZh ? 'zh-CN' : 'en-US';
  return rawTasks.map((t) => {
    const seed = SEED_TASK_MAP[t?.id];
    if (seed && (t.title === seed['zh-CN'] || t.title === seed['en-US'])) {
      return { ...t, title: seed[key] };
    }
    return t;
  });
}

export function onEvent(event, state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawTitle = typeof config?.boardTitle === 'string' ? config.boardTitle.trim() : '';
  const boardTitle =
    rawTitle && rawTitle !== 'SPRINT BOARD'
      ? rawTitle
      : state?.boardTitle && state.boardTitle !== 'SPRINT BOARD' && state.boardTitle !== '冲刺看板'
        ? state.boardTitle
        : isZh
          ? '冲刺看板'
          : 'SPRINT BOARD';
  const defaultPriority =
    config?.defaultPriority === 'P0' || config?.defaultPriority === 'P1' || config?.defaultPriority === 'P2'
      ? config.defaultPriority
      : state?.defaultPriority || 'P1';

  let tasks = localizeTasks(state?.tasks, isZh);

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};

  let busNote = state?.busNote || (isZh ? '本地总线 · 0 FPS' : 'local bus · 0 FPS');
  if (event?.source === 'ui:locale') {
    if (busNote === 'local bus · 0 FPS' || busNote === '本地总线 · 0 FPS') {
      busNote = isZh ? '本地总线 · 0 FPS' : 'local bus · 0 FPS';
    }
  } else if (event?.topic === 'ci.build') {
    const status = typeof payload.status === 'string' ? payload.status : 'ok';
    const title = typeof payload.title === 'string' ? payload.title : 'CI Build';
    busNote = title + ' (' + status + ')';
  } else if (
    event?.topic === 'kanban.updated' &&
    typeof event?.source === 'string' &&
    !event.source.startsWith('action:com.pulsehub.mini-kanban:')
  ) {
    if (Array.isArray(payload.tasks) && payload.tasks.length > 0) {
      tasks = localizeTasks(payload.tasks, isZh);
    }
    if (typeof payload.action === 'string') {
      busNote = (isZh ? '已同步 · ' : 'synced · ') + payload.action;
    }
  }

  return {
    ...state,
    boardTitle,
    defaultPriority,
    tasks,
    busNote,
    overrideBg: config?.overrideBg || state?.overrideBg || '',
    overrideAccent: config?.overrideAccent || state?.overrideAccent || '',
    updatedAt: event?.ts || Date.now(),
  };
}
