const DEFAULT_NOTES = [
  {
    id: 'pin-notes',
    tag: '速记',
    pinned: true,
    title: 'Release Checklist',
    content: [
      '### Release Notes · v0.1',
      '- 静止状态下自动休眠节省功耗',
      '- 发布前已完成基础回归检查',
      '> 纯本地运行，支持一键同步至每日简报。',
      '```bash',
      'pnpm typecheck && pnpm test',
      '```',
      'Docs: [Pulse Hub](https://github.com/One-h/pulse-hub)',
    ].join('\n'),
  },
  {
    id: 'ideas',
    tag: '灵感',
    pinned: false,
    title: '效率灵感',
    content: [
      '## 下一步计划',
      '- 优化多主题切换时的对比度与留白',
      '- 支持将重要便签片段同步到每日简报',
    ].join('\n'),
  },
  {
    id: 'cmds',
    tag: '快捷',
    pinned: false,
    title: '常用操作',
    content: [
      '### 快捷指令',
      '- 按 `⌘K` 打开 AI 助手生成或修改卡片',
      '- 按 `⌘,` 打开设置面板切换主题或快捷键',
    ].join('\n'),
  },
];

export function onEvent(event, state = {}, config = {}) {
  const badgeLabel =
    typeof config?.badgeLabel === 'string' && config.badgeLabel.trim()
      ? config.badgeLabel.trim()
      : state?.badgeLabel || 'SCRATCHPAD';
  const defaultMode =
    config?.defaultMode === 'write' || config?.defaultMode === 'preview'
      ? config.defaultMode
      : state?.viewMode || 'preview';

  const prevNotes =
    Array.isArray(state?.notes) && state.notes.length > 0 ? state.notes : DEFAULT_NOTES;

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};

  let focusHint = state?.focusHint || 'ready';
  if (event?.topic === 'focus.timer') {
    const mode = typeof payload.mode === 'string' ? payload.mode : 'focus';
    const label = typeof payload.label === 'string' ? payload.label : 'Deep Work';
    focusHint = label + ' · ' + mode;
  }

  let lastPublishedSummary = state?.lastPublishedSummary || '';
  if (
    event?.topic === 'notes.updated' &&
    typeof payload.snippet === 'string' &&
    payload.snippet.trim()
  ) {
    lastPublishedSummary = payload.snippet.trim().slice(0, 72);
  }

  let aiTodoDraft = typeof state?.aiTodoDraft === 'string' ? state.aiTodoDraft : '';
  if (event?.topic === 'notes.ai_todos') {
    if (typeof payload.text === 'string' && payload.text.trim()) {
      aiTodoDraft = payload.text;
    } else if (typeof payload.result === 'string' && payload.result.trim()) {
      aiTodoDraft = payload.result;
    }
  }

  const viewMode =
    event?.source === 'ui:config'
      ? defaultMode
      : state?.viewMode === 'write' || state?.viewMode === 'preview'
        ? state.viewMode
        : defaultMode;

  return {
    ...state,
    badgeLabel,
    viewMode,
    activeNoteId: typeof state?.activeNoteId === 'string' ? state.activeNoteId : prevNotes[0].id,
    notes: prevNotes,
    focusHint,
    lastPublishedSummary,
    ...(aiTodoDraft ? { aiTodoDraft } : {}),
    overrideBg: config?.overrideBg || state?.overrideBg || '',
    overrideAccent: config?.overrideAccent || state?.overrideAccent || '',
    updatedAt: event?.ts || Date.now(),
  };
}

export function toContext(state = {}, config = {}) {
  const rawNotes =
    Array.isArray(state?.notes) && state.notes.length > 0 ? state.notes : DEFAULT_NOTES;
  const notes = rawNotes
    .filter((n) => n && typeof n === 'object')
    .map((n) => ({
      id: String(n.id || ''),
      tag: String(n.tag || '速记'),
      pinned: Boolean(n.pinned),
      title: String(n.title || ''),
      content: String(n.content || ''),
    }));
  const activeNoteId =
    typeof state?.activeNoteId === 'string' && state.activeNoteId.trim()
      ? state.activeNoteId
      : notes[0]?.id || '';
  const activeNote = notes.find((n) => n.id === activeNoteId) || notes[0] || null;
  const out = {
    badgeLabel:
      typeof state?.badgeLabel === 'string' && state.badgeLabel.trim()
        ? state.badgeLabel.trim()
        : typeof config?.badgeLabel === 'string' && config.badgeLabel.trim()
          ? config.badgeLabel.trim()
          : 'SCRATCH',
    viewMode:
      state?.viewMode === 'write' || state?.viewMode === 'preview'
        ? state.viewMode
        : config?.defaultMode === 'write'
          ? 'write'
          : 'preview',
    activeNoteId,
    activeNote,
    notesCount: notes.length,
    notes,
  };
  if (typeof state?.focusHint === 'string' && state.focusHint.trim()) {
    out.focusHint = state.focusHint.trim();
  }
  if (typeof state?.lastPublishedSummary === 'string' && state.lastPublishedSummary.trim()) {
    out.lastPublishedSummary = state.lastPublishedSummary.trim();
  }
  return out;
}
