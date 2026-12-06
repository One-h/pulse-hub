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
    tag: 'Docs',
    'zh-CN': '速记便签 Markdown 优化',
    'en-US': 'Scratchpad Markdown polish',
  },
  'kb-3': {
    stage: 'doing',
    priority: 'P1',
    tag: 'UI',
    'zh-CN': '每日工作简报视图梳理',
    'en-US': 'Daily briefing layout polish',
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

  let busNote = state?.busNote || (isZh ? '就绪' : 'Ready');
  if (event?.source === 'ui:locale') {
    if (busNote === 'Ready' || busNote === '就绪' || busNote === 'local bus · 0 FPS' || busNote === '本地总线 · 0 FPS') {
      busNote = isZh ? '就绪' : 'Ready';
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

export function toContext(state = {}, config = {}, meta = {}) {
  const boardTitle =
    typeof state?.boardTitle === 'string' && state.boardTitle.trim()
      ? state.boardTitle.trim()
      : typeof config?.boardTitle === 'string' && config.boardTitle.trim()
        ? config.boardTitle.trim()
        : 'Sprint Board';
  const tasks =
    Array.isArray(state?.tasks) && state.tasks.length > 0
      ? state.tasks
      : buildDefaultTasks(meta?.locale === 'zh-CN');
  const todo = [];
  const doing = [];
  const done = [];
  for (const t of tasks) {
    if (!t || typeof t !== 'object') continue;
    const item = {
      id: String(t.id || ''),
      title: String(t.title || ''),
      priority: String(t.priority || 'P1'),
      tag: String(t.tag || 'Task'),
    };
    if (t.stage === 'doing') doing.push(item);
    else if (t.stage === 'done') done.push(item);
    else todo.push(item);
  }
  const out = {
    boardTitle,
    counts: {
      total: todo.length + doing.length + done.length,
      todo: todo.length,
      doing: doing.length,
      done: done.length,
    },
    doing,
    todo,
    done,
  };
  if (typeof state?.busNote === 'string' && state.busNote.trim()) {
    out.busNote = state.busNote.trim();
  }
  return out;
}
