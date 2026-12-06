const DEFAULT_TASKS = [
  { id: 'kb-1', title: 'Pointer drag scrubber tests', stage: 'done', priority: 'P0', tag: 'Canvas' },
  { id: 'kb-2', title: 'Markdown scratchpad preview', stage: 'doing', priority: 'P1', tag: 'Sandbox' },
  { id: 'kb-3', title: 'Daily briefing SchemaCard', stage: 'doing', priority: 'P1', tag: 'Schema' },
  { id: 'kb-4', title: 'Capture multi-theme evidence', stage: 'todo', priority: 'P0', tag: 'QA' },
  { id: 'kb-5', title: 'Run cargo clippy & vitest', stage: 'todo', priority: 'P2', tag: 'CI' },
];

export function onEvent(event, state = {}, config = {}) {
  const boardTitle =
    typeof config?.boardTitle === 'string' && config.boardTitle.trim()
      ? config.boardTitle.trim()
      : state?.boardTitle || 'SPRINT BOARD';
  const defaultPriority =
    config?.defaultPriority === 'P0' || config?.defaultPriority === 'P1' || config?.defaultPriority === 'P2'
      ? config.defaultPriority
      : state?.defaultPriority || 'P1';

  let tasks =
    Array.isArray(state?.tasks) && state.tasks.length > 0 ? state.tasks : DEFAULT_TASKS;

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};

  let busNote = state?.busNote || 'local bus · 0 FPS';
  if (event?.topic === 'ci.build') {
    const status = typeof payload.status === 'string' ? payload.status : 'ok';
    const title = typeof payload.title === 'string' ? payload.title : 'CI Build';
    busNote = title + ' (' + status + ')';
  } else if (
    event?.topic === 'kanban.updated' &&
    typeof event?.source === 'string' &&
    !event.source.startsWith('action:com.pulsehub.mini-kanban:')
  ) {
    if (Array.isArray(payload.tasks) && payload.tasks.length > 0) {
      tasks = payload.tasks;
    }
    if (typeof payload.action === 'string') {
      busNote = 'synced · ' + payload.action;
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

export function toContext(state = {}, config = {}) {
  const boardTitle =
    typeof state?.boardTitle === 'string' && state.boardTitle.trim()
      ? state.boardTitle.trim()
      : typeof config?.boardTitle === 'string' && config.boardTitle.trim()
        ? config.boardTitle.trim()
        : 'Sprint Board';
  const tasks =
    Array.isArray(state?.tasks) && state.tasks.length > 0 ? state.tasks : DEFAULT_TASKS;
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
