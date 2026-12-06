const SEED_NOTES = {
  'pin-notes': {
    pinned: true,
    'zh-CN': {
      tag: '速记',
      title: '发布清单',
      content: [
        '### 发布备注 · v0.1',
        '- **静止 0 FPS** 全主题验证通过',
        '- 提 PR 前运行 `pnpm schema:check`',
        '> `html-sandbox` 零外部 CDN 依赖。',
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
        '- **Static 0 FPS** verified across themes',
        '- Run `pnpm schema:check` before PR',
        '> Zero external CDN links inside `html-sandbox`.',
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
      title: '架构构想',
      content: [
        '## 后续规划',
        '- 将 `canvas-worker` 指针回溯与 Event Bus 回放联动',
        '- 向 `notes.updated` 主题共享 Markdown 片段',
      ].join('\n'),
    },
    'en-US': {
      tag: 'Ideas',
      title: 'Architecture Ideas',
      content: [
        '## Next Iteration',
        '- Pair `canvas-worker` pointer scrubbing with Event Bus replay',
        '- Share Markdown snippets to `notes.updated` topic',
      ].join('\n'),
    },
  },
  cmds: {
    pinned: false,
    'zh-CN': {
      tag: '命令',
      title: '常用命令',
      content: [
        '### 常用脚本',
        '```bash',
        'cargo test --workspace -- --skip e2e_real_',
        '```',
        '- 使用快捷键 `⌘K` 唤起 ACP Agent',
      ].join('\n'),
    },
    'en-US': {
      tag: 'Cmds',
      title: 'Local Commands',
      content: [
        '### Quick Snippets',
        '```bash',
        'cargo test --workspace -- --skip e2e_real_',
        '```',
        '- Use `⌘K` to summon ACP Agent',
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
    overrideBg: config?.overrideBg || state?.overrideBg || '',
    overrideAccent: config?.overrideAccent || state?.overrideAccent || '',
    updatedAt: event?.ts || Date.now(),
  };
}
