function defaultButtons(isZh) {
  return [
    {
      id: 'btn-daily-summary',
      title: isZh ? '今日工作复盘' : 'Daily Recap',
      subtitle: isZh ? 'AI 汇总代码与进展' : 'AI progress digest',
      kind: 'ai',
      actionId: 'ai_quick_prompt',
      instruction: isZh
        ? '请结合当前工作区状态，用 3–5 条要点总结今日已完成进展、待处理阻塞与下一步计划。'
        : 'Summarize today’s completed work, current blockers, and next steps in 3–5 concise bullets.',
    },
    {
      id: 'btn-code-review',
      title: isZh ? '自检待提交改动' : 'Pre-Commit Check',
      subtitle: isZh ? 'AI 查漏与测试建议' : 'AI diff & test review',
      kind: 'ai',
      actionId: 'ai_quick_prompt',
      instruction: isZh
        ? '请审查当前工作区改动，重点指出潜在边界 bug、类型安全隐患与缺失的回归测试用例。'
        : 'Review current workspace changes for edge-case bugs, type safety risks, and missing tests.',
    },
    {
      id: 'btn-release-notes',
      title: isZh ? '生成发版说明' : 'Draft Changelog',
      subtitle: isZh ? 'AI 提炼变更清单' : 'AI release notes',
      kind: 'ai',
      actionId: 'ai_quick_prompt',
      instruction: isZh
        ? '请整理最近的提交记录，按「新增功能 / 问题修复 / 体验优化」生成一份简洁的中文发版说明。'
        : 'Organize recent commits into concise release notes grouped by Features, Fixes, and Improvements.',
    },
    {
      id: 'btn-ping-local',
      title: isZh ? '本地服务探活' : 'Ping Local API',
      subtitle: isZh ? '检查本地接口状态' : 'Check local health',
      kind: 'webhook',
      actionId: 'ping_local_service',
      instruction: '',
    },
  ];
}

function normalizeButtons(raw, isZh) {
  if (!Array.isArray(raw) || raw.length === 0) return defaultButtons(isZh);
  return raw
    .filter((b) => b && typeof b === 'object' && typeof b.title === 'string' && b.title.trim())
    .slice(0, 9)
    .map((b, idx) => ({
      id: typeof b.id === 'string' && b.id ? b.id : `btn-${idx + 1}`,
      title: String(b.title).trim().slice(0, 32),
      subtitle: typeof b.subtitle === 'string' ? b.subtitle.trim().slice(0, 48) : '',
      kind: b.kind === 'webhook' || b.kind === 'bus' ? b.kind : 'ai',
      actionId:
        typeof b.actionId === 'string' && b.actionId
          ? b.actionId
          : b.kind === 'webhook'
            ? 'ping_local_service'
            : b.kind === 'bus'
              ? 'emit_deck_event'
              : 'ai_quick_prompt',
      instruction: typeof b.instruction === 'string' ? b.instruction.trim().slice(0, 400) : '',
    }));
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
  };

  const columns = config?.columns === 3 ? 3 : 2;
  const deckTitle =
    typeof config?.deckTitle === 'string' && config.deckTitle.trim()
      ? config.deckTitle.trim()
      : isZh
        ? '快捷指令台'
        : 'ACTION DECK';

  const hasCustomButtons = Array.isArray(state?.buttons) && Boolean(state?.customized);
  let buttons =
    Array.isArray(p.buttons)
      ? normalizeButtons(p.buttons, isZh)
      : hasCustomButtons
        ? normalizeButtons(state.buttons, isZh)
        : defaultButtons(isZh);

  let lastTriggerLabel =
    typeof state?.lastTriggerLabel === 'string' && event?.source !== 'ui:locale'
      ? state.lastTriggerLabel
      : '';
  let lastTriggerAt = typeof state?.lastTriggerAt === 'number' ? state.lastTriggerAt : 0;
  let lastAiOutput = typeof state?.lastAiOutput === 'string' ? state.lastAiOutput : '';

  if (event?.topic === 'deck.trigger') {
    if (typeof p.title === 'string' && p.title.trim()) {
      lastTriggerLabel = p.title.trim();
      lastTriggerAt = event.ts || Date.now();
    } else if (typeof p.label === 'string' && p.label.trim()) {
      lastTriggerLabel = p.label.trim();
      lastTriggerAt = event.ts || Date.now();
    }
  } else if (event?.topic === 'deck.ai.result') {
    if (typeof p.text === 'string' && p.text.trim()) lastAiOutput = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) lastAiOutput = p.result;
    lastTriggerAt = event.ts || Date.now();
  }

  return {
    deckTitle,
    columns,
    buttons,
    customized: Boolean(p.customized ?? state?.customized ?? false),
    lastTriggerLabel,
    lastTriggerAt,
    lastAiOutput,
    updatedAt: event.ts || Date.now(),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const buttons = Array.isArray(state?.buttons) ? state.buttons : [];
  return {
    deckTitle: config?.deckTitle || state?.deckTitle || 'Quick Action Deck',
    columns: config?.columns === 3 ? 3 : 2,
    buttonCount: buttons.length,
    buttons: buttons.slice(0, 9).map((b) => ({
      id: b.id,
      title: b.title,
      kind: b.kind,
      actionId: b.actionId,
    })),
    lastTriggerLabel: state?.lastTriggerLabel || '',
    hasLastAiOutput: Boolean(typeof state?.lastAiOutput === 'string' && state.lastAiOutput.trim()),
  };
}
