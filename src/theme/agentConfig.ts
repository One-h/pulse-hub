import type { RendererKind, ResolvedLocale } from '../generated/protocol';

export interface DetectedAcpAgent {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
}

export interface TargetWidgetContext {
  widgetId: string;
  name: string;
  renderer: RendererKind;
  topics?: string[];
}

export interface AcpPromptContext {
  activeCanvasId: string;
  canvasId?: string;
  activeCanvasName?: string;
  sessionId: string;
  systemPrompt?: string | null;
  autoDeliverArtifacts?: boolean;
  locale?: ResolvedLocale;
}

function collapseSingleLineCoord(raw: string | undefined, fallback: string): string {
  const collapsed = (raw ?? '').trim().replace(/\s+/g, ' ');
  return collapsed || fallback;
}

export function stripInjectedAcpPromptContext(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('[Pulse Hub ') ||
    trimmed.startsWith('[System Prompt]') ||
    trimmed.startsWith('[Resumed session context')
  ) {
    const markers = ['\n[Current user request]', '\nUser request:'];
    let bestIdx = -1;
    let bestLen = 0;
    for (const marker of markers) {
      const idx = trimmed.lastIndexOf(marker);
      if (idx > bestIdx) {
        bestIdx = idx;
        bestLen = marker.length;
      }
    }
    if (bestIdx >= 0) {
      const tail = trimmed.slice(bestIdx + bestLen).trim();
      if (tail.length > 0) {
        return tail;
      }
    }
  }
  return trimmed;
}

export function buildAutoDeliverArtifactsGuidance(
  sessionId: string,
  locale: ResolvedLocale = 'en-US',
): string {
  const sid = collapseSingleLineCoord(sessionId, 'acp-session');
  if (locale === 'zh-CN') {
    return [
      `自动交付画布产物：已开启（sourceSessionId: "${sid}"，调用 canvas_deliver 时传入）`,
      '职责分工：报告、表格、图表、方案、PR 与图谱直接交付至画布卡片完整呈现；交付后对话保持极简导读（1–3 句核心结论、指向卡片标题、待决策事项或下一步）：',
      '- 主力推荐·动态简报卡 -> kind: "rich" + canvas_rich_patch：根因复盘、灰度/发布监控、性能/CI 对比、开发测试推进与多维报告，先建 rich 卡（kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/sketch）并用 canvas_rich_patch 增量刷新指标与追加条目。',
      '- 2D 白板/信息图解 -> 展示 2D 空间看板、信息海报、架构分区、多区域对比或焦点结论图解时，优先在 kind: "rich" 或图谱节点 blocks 中使用 type: "sketch"（善用外框分组 + 椭圆高亮核心指标 + 10 色语义描边 + 简短人话批注）。',
      '- 代码交付/PR 评审 -> kind: "pr"（原生 PR 卡：分支、CI、变更统计、checklist）。',
      '- 多分支探索/分叉推演/架构流 -> kind: "graph" + canvas_graph_patch（verified/rejected/decided 节点、fileRef 与 evidence，节点与边保持精简短词；节点支持内嵌 blocks 如紧凑 table/kpi/bar_chart/callout/checklist/sketch，多 Case 对照或数据矩阵直接嵌在节点内避免拆碎）。',
      '- UI 对比/交互原型/长文 -> kind: "rich"（media_compare slider/gallery）、kind: "html" 原型/图表，或纯长文 kind: "markdown"。',
      '- 持续监控 -> 盯守服务/CI/日志/接口并在变化时自动回馈当前会话，用 canvas_deliver 附带 liveProposal + acpFeedback 创建待审批监控卡。',
      '- 简单问答/快速查询 -> 直接用文本回复。',
      '语言对齐（zh-CN）：面向用户的标题、标签、摘要与备注统一用简体中文（zh-CN），除非用户另指定语言；代码、路径、分支名与命令保持原文。',
    ].join('\n');
  }
  return [
    `Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: "${sid}"; pass to canvas_deliver)`,
    'Canvas holds full reports, tables, charts, PRs & graphs; keep chat to a 1-3 sentence brief (outcome, card title, decisions/next steps):',
    '- Primary brief -> kind: "rich" + canvas_rich_patch (kpi, bar_chart, table, sparkline, timeline, progress, checklist, status_grid, tabs, sketch); patch live.',
    '- 2D board/diagram -> type: "sketch" in rich/graph blocks (frames, ellipse focus, 10 colors, notes).',
    '- PR -> kind: "pr" (branch, CI, diff stats, checklist).',
    '- Multi-branch/flow -> kind: "graph" + canvas_graph_patch (verified/rejected/decided, fileRef, evidence; blocks: table/kpi/bar_chart/callout/checklist/sketch).',
    '- Visual QA/prototypes -> kind: "rich" (media_compare slider/gallery), kind: "html", or kind: "markdown".',
    '- Live monitor -> watch services/CI/logs via canvas_deliver (liveProposal + acpFeedback).',
    '- Quick Q&A -> reply directly in text.',
    'Language (en-US): user-facing labels/notes in en-US unless asked otherwise; keep code/paths/commands verbatim.',
  ].join('\n');
}

export function buildDefaultAcpContextPrompt(acpContext: AcpPromptContext): string {
  const cardCanvasId = collapseSingleLineCoord(
    acpContext.canvasId?.trim() ? acpContext.canvasId : acpContext.activeCanvasId,
    'default',
  );
  const activeCanvasId = collapseSingleLineCoord(acpContext.activeCanvasId, cardCanvasId);
  const sessionId = collapseSingleLineCoord(acpContext.sessionId, 'acp-session');
  const locale: ResolvedLocale = acpContext.locale ?? 'en-US';
  const lines = [
    '[Pulse Hub Context]',
    `canvasId: ${cardCanvasId} | activeCanvasId: ${activeCanvasId} | sessionId: ${sessionId} | locale: ${locale}`,
    'MCP tools: acp_list, acp_read, acp_spawn, acp_send, acp_archive, acp_delete, canvas_context, canvas_deliver, canvas_rich_patch, canvas_graph_patch, canvas_graph_read, ui_ask.',
  ];
  if (acpContext.autoDeliverArtifacts) {
    lines.push(buildAutoDeliverArtifactsGuidance(sessionId, locale));
  }
  return lines.join('\n');
}

export function buildAcpSessionCardPrompt(
  instruction: string,
  acpContext: AcpPromptContext,
): string {
  const trimmed = instruction.trim();
  const parts = [buildDefaultAcpContextPrompt(acpContext)];
  const systemPrompt = acpContext.systemPrompt?.trim();
  if (systemPrompt) {
    parts.push(`[System Prompt]\n${systemPrompt}`);
  }
  parts.push(`User request: ${trimmed}`);
  return parts.join('\n\n');
}

export function buildTargetedAgentPrompt(
  instruction: string,
  target: TargetWidgetContext | null,
  acpContext?: AcpPromptContext,
): string {
  const trimmed = instruction.trim();
  if (!target) {
    if (!acpContext) {
      return trimmed;
    }
    return buildAcpSessionCardPrompt(trimmed, acpContext);
  }
  const topicsLine =
    target.topics && target.topics.length > 0
      ? `\n- topics: ${target.topics.join(', ')}`
      : '';
  const coordLines = acpContext
    ? `\n- activeCanvasId: ${acpContext.activeCanvasId}\n- sessionId: ${acpContext.sessionId}\n- locale: ${acpContext.locale ?? 'en-US'}`
    : '';
  const inspectHint =
    target.renderer === 'html-sandbox'
      ? `1. Call MCP \`widget_read\` with \`{"id":"${target.widgetId}"}\` to inspect the current manifest, logicJs, viewHtml, and state.`
      : `1. Call MCP \`widget_read\` with \`{"id":"${target.widgetId}"}\` to inspect the current manifest, logicJs, viewJs, and state.`;
  const sandboxHint =
    target.renderer === 'html-sandbox'
      ? '2. Apply the requested modification cleanly inside `viewHtml` using `--ph-*` CSS variables and `window.pulseHub` while preserving strict sandbox rules (no network/localStorage/Tauri IPC).'
      : '2. Apply the requested modification cleanly while preserving manifest permissions and design token styling.';
  return [
    '[Pulse Hub Target Widget Context]',
    `- widgetId: ${target.widgetId}`,
    `- name: ${target.name}`,
    `- renderer: ${target.renderer}${topicsLine}${coordLines}`,
    '',
    'Modify ONLY this target widget unless asked otherwise:',
    inspectHint,
    sandboxHint,
    '3. Call MCP `widget_verify` with the updated `package` to verify static rules and live frontend sandbox execution (`passed: true`, `frameDurationMs <= 8`). If `runtimeError` is returned, fix the code and re-verify.',
    '4. Call MCP `widget_write` with the verified `package` to hot-update the widget on the canvas.',
    '',
    `User request: ${trimmed}`,
  ].join('\n');
}

export interface AgentPreference {
  selectedId: string;
  customCommand: string;
  customArgs: string;
}

const AGENT_PREF_KEY = 'pulse-hub:agent-pref';

export function loadAgentPreference(): AgentPreference {
  try {
    const raw = window.localStorage.getItem(AGENT_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AgentPreference>;
      return {
        selectedId: parsed.selectedId ?? '',
        customCommand: parsed.customCommand ?? '',
        customArgs: parsed.customArgs ?? '',
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { selectedId: '', customCommand: '', customArgs: '' };
}

export function saveAgentPreference(pref: AgentPreference): void {
  try {
    window.localStorage.setItem(AGENT_PREF_KEY, JSON.stringify(pref));
  } catch {
    // Ignore storage errors
  }
}

export function resolveActiveAgentSpec(
  agents: DetectedAcpAgent[],
  pref: AgentPreference,
): { id: string; label: string; command: string; args: string[] } | null {
  if (pref.selectedId === 'custom' && pref.customCommand.trim()) {
    return {
      id: 'custom',
      label: pref.customCommand.trim(),
      command: pref.customCommand.trim(),
      args: pref.customArgs
        .trim()
        .split(/\s+/)
        .filter((s) => s.length > 0),
    };
  }

  const chosen = agents.find((a) => a.id === pref.selectedId && a.installed);
  if (chosen) return chosen;

  const firstInstalled = agents.find((a) => a.installed);
  if (firstInstalled) return firstInstalled;

  return agents[0] ?? null;
}
