const DEFAULT_NOTES = [
  {
    id: 'pin-notes',
    tag: '速记',
    pinned: true,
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
  {
    id: 'ideas',
    tag: '灵感',
    pinned: false,
    title: 'Architecture Ideas',
    content: [
      '## Next Iteration',
      '- Pair `canvas-worker` pointer scrubbing with Event Bus replay',
      '- Share Markdown snippets to `notes.updated` topic',
    ].join('\n'),
  },
  {
    id: 'cmds',
    tag: '命令',
    pinned: false,
    title: 'Local Commands',
    content: [
      '### Quick Snippets',
      '```bash',
      'cargo test --workspace -- --skip e2e_real_',
      '```',
      '- Use `⌘K` to summon ACP Agent',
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
