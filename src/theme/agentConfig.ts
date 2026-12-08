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
      '按任务类型选择最清晰的画布卡片：',
      '- 线性任务/发布/测试 -> kind: "rich"（timeline + progress + checklist/status_grid）。',
      '- 排障/根因分析/探索 -> kind: "graph"（因果边、verified/rejected 分支、fileRef 与 evidence；通过 canvas_graph_patch 增量更新）。',
      '- 性能/CI 基准对比 -> kind: "rich"（kpi + bar_chart + table/sparkline）或 kind: "html" 图表。',
      '- UI 改动/视觉验收/原型 -> kind: "rich"（media_compare 的 slider/gallery）或 kind: "html" 原型。',
      '- 架构/模块数据流 -> kind: "graph"（子系统分组与 decided 节点）或 kind: "html" 图示。',
      '- 代码交付/PR 评审 -> kind: "pr"（分支、CI、变更统计、checklist）。',
      '- 多维分析报告 -> kind: "rich"（tabs 搭配 KPI/table 概览）或适合长文时用 kind: "markdown"。',
      '- 简单问答/快速查询 -> 直接用文本回复。',
      '语言对齐（zh-CN）：面向用户的产物标题、分组名、节点标题/摘要、图表/指标标签与时间线备注统一使用简体中文（zh-CN），除非用户在请求中明确指定其他语言；代码标识符、文件路径、分支名与命令保持原文。',
    ].join('\n');
  }
  return [
    `Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: "${sid}"; pass to canvas_deliver)`,
    'Route each task to its clearest canvas card:',
    '- Linear tasks/releases/QA -> kind: "rich" (timeline + progress + checklist/status_grid).',
    '- Bug triage/root-cause -> kind: "graph" (causal edges, verified/rejected branches, fileRef & evidence; canvas_graph_patch).',
    '- Perf/CI benchmarks -> kind: "rich" (kpi + bar_chart + table/sparkline) or kind: "html" chart.',
    '- UI changes/visual QA -> kind: "rich" (media_compare slider/gallery) or kind: "html" prototype.',
    '- Architecture/data flow -> kind: "graph" (subsystem groups & decided nodes) or kind: "html" diagram.',
    '- Code delivery/PR review -> kind: "pr" (branch, CI, diff stats, checklist).',
    '- Multi-angle report -> kind: "rich" (tabs with KPI/table) or kind: "markdown" when prose fits.',
    '- Quick Q&A/lookup -> reply directly in text.',
    'Language (en-US): use en-US for user-facing titles, group/node text, chart/KPI labels & timeline notes unless the user asks otherwise; keep code symbols, paths, branch names & commands verbatim.',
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
    'MCP tools: acp_list, acp_read, acp_spawn, acp_send, acp_archive, acp_delete, canvas_context, canvas_deliver, canvas_graph_patch, canvas_graph_read, ui_ask.',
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
