const SEED_NOTES = {
  'pin-notes': {
    pinned: true,
    'zh-CN': {
      tag: '速记',
      title: '发布清单',
      content: [
        '### 发布备注 · v0.1',
        '- 静止状态下自动休眠节省功耗',
        '- 发布前已完成基础回归检查',
        '> 纯本地运行，支持一键同步至每日简报。',
        '```bash',
        'pnpm typecheck && pnpm test',
        '```',
        '文档: [Pulse Hub](https://github.com/One-h/pulse-hub)',
      ].join('\n'),
    },
    'en-US': {
      tag: 'Notes',
      title: 'Release Checklist',
      content: [
        '### Release Notes · v0.1',
        '- Sleeps automatically when idle to save power',
        '- Pre-release checks passed',
        '> Runs locally with one-click sync to Daily Briefing.',
        '```bash',
        'pnpm typecheck && pnpm test',
        '```',
        'Docs: [Pulse Hub](https://github.com/One-h/pulse-hub)',
      ].join('\n'),
    },
  },
  ideas: {
    pinned: false,
    'zh-CN': {
      tag: '灵感',
      title: '效率灵感',
      content: [
        '## 下一步计划',
        '- 优化多主题切换时的对比度与留白',
        '- 支持将重要便签片段同步到每日简报',
      ].join('\n'),
    },
    'en-US': {
      tag: 'Ideas',
      title: 'Productivity Ideas',
      content: [
        '## Next Steps',
        '- Refine contrast & spacing across themes',
        '- Sync key note snippets to Daily Briefing',
      ].join('\n'),
    },
  },
  cmds: {
    pinned: false,
    'zh-CN': {
      tag: '快捷',
      title: '常用操作',
      content: [
        '### 快捷指令',
        '- 按 `⌘K` 打开 AI 助手生成或修改卡片',
        '- 按 `⌘,` 打开设置面板切换主题或快捷键',
      ].join('\n'),
    },
    'en-US': {
      tag: 'Shortcuts',
      title: 'Quick Shortcuts',
      content: [
        '### Quick Shortcuts',
        '- Press `⌘K` to open AI Assistant to generate or edit cards',
        '- Press `⌘,` to open Settings for themes & shortcuts',
      ].join('\n'),
    },
  },
};

function buildDefaultNotes(isZh) {
  const key = isZh ? 'zh-CN' : 'en-US';
  return ['pin-notes', 'ideas', 'cmds'].map((id) => ({
    id,
    tag: SEED_NOTES[id][key].tag,
    pinned: SEED_NOTES[id].pinned,
    title: SEED_NOTES[id][key].title,
    content: SEED_NOTES[id][key].content,
  }));
}

function localizeNotes(rawNotes, isZh) {
  if (!Array.isArray(rawNotes) || rawNotes.length === 0) {
    return buildDefaultNotes(isZh);
  }
  const targetKey = isZh ? 'zh-CN' : 'en-US';
  return rawNotes.map((n) => {
    const seed = SEED_NOTES[n?.id];
    if (!seed) return n;
    const isSeedTag = n.tag === seed['zh-CN'].tag || n.tag === seed['en-US'].tag || n.tag === '速记' || n.tag === '灵感' || n.tag === '命令';
    const isSeedTitle =
      n.title === seed['zh-CN'].title ||
      n.title === seed['en-US'].title ||
      n.title === 'Release Checklist' ||
      n.title === 'Architecture Ideas' ||
      n.title === 'Local Commands';
    const isSeedContent =
      n.content === seed['zh-CN'].content ||
      n.content === seed['en-US'].content;
    return {
      ...n,
      tag: isSeedTag ? seed[targetKey].tag : n.tag,
      title: isSeedTitle ? seed[targetKey].title : n.title,
      content: isSeedContent ? seed[targetKey].content : n.content,
    };
  });
}

export function onEvent(event, state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawBadge = typeof config?.badgeLabel === 'string' ? config.badgeLabel.trim() : '';
  const badgeLabel =
    rawBadge && rawBadge !== 'SCRATCHPAD'
      ? rawBadge
      : state?.badgeLabel && state.badgeLabel !== 'SCRATCHPAD' && state.badgeLabel !== '速记便签'
        ? state.badgeLabel
        : isZh
          ? '速记便签'
          : 'SCRATCHPAD';
  const defaultMode =
    config?.defaultMode === 'write' || config?.defaultMode === 'preview'
      ? config.defaultMode
      : state?.viewMode || 'preview';

  const prevNotes = localizeNotes(state?.notes, isZh);

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};

  let focusHint = state?.focusHint || (isZh ? '就绪' : 'ready');
  if (event?.topic === 'focus.timer' && event?.source !== 'ui:locale' && event?.source !== 'ui:config') {
    const mode = typeof payload.mode === 'string' ? payload.mode : 'focus';
    const label = typeof payload.label === 'string' ? payload.label : isZh ? '深度专注' : 'Deep Work';
    focusHint = label + ' · ' + mode;
  } else if (event?.source === 'ui:locale') {
    if (focusHint === 'ready' || focusHint === '就绪') {
      focusHint = isZh ? '就绪' : 'ready';
    }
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

export function toContext(state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawNotes =
    Array.isArray(state?.notes) && state.notes.length > 0 ? state.notes : buildDefaultNotes(isZh);
  const notes = rawNotes
    .filter((n) => n && typeof n === 'object')
    .map((n) => ({
      id: String(n.id || ''),
      tag: String(n.tag || (isZh ? '速记' : 'Notes')),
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
