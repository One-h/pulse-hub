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
      '职责分工：过程与结果在画布卡片完整呈现；对话保持极简导读（1–3 句核心结论、卡片标题、待决策事项或下一步）：',
      '- 默认主力 -> kind: "rich" + canvas_rich_patch：优先统一白板（kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/sketch）+ type: "sketch"；同一白板优先用 append_items 按 id 原地续画同一 sketch（from->to 连线及同 id 改 gray/dashed，旧块设 faded: true）+ append_block 混排 kpi/checklist/table/callout。优先 layout: "stack" 或 width: 560–640 竖向长卷（勿硬压缩在同一张横图里，禁单列全 default 无填充 rect 叠叠乐）：对比用 columns: 2（左 gray/red vs 右 green/teal + fill: true），分区用 group，重点用 ellipse+fill: true。字段: sketch(id,kind,x,y,w,h,text,label,color,fill), callout(title,text,tone)。',
      '- 代码 -> kind: "pr"（分支、CI、变更、checklist）。',
      '- 图谱 -> kind: "graph" + canvas_graph_patch：仅在多分支排障或证伪（rejected/refutes）时用（verified/rejected/decided、fileRef、evidence、blocks）。',
      '- 对比/原型 -> kind: "rich"（media_compare slider/gallery）、kind: "html" 或 kind: "markdown"。',
      '- 监控 -> canvas_deliver（liveProposal+acpFeedback）。问答 -> 直接用文本回复。',
      '内容铁律：只画实质结论，严禁画工具流水账（不列 rg 无匹配/文件列表/沙箱重试，仅提炼结论/根因/决策/下一步）并保持色彩克制；禁止内部 id（如 pivot-115）作标题。',
      '语言对齐（zh-CN）：标题与备注用简体中文，代码路径保持原文。',
    ].join('\n');
  }
  return [
    `Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: "${sid}"; pass to canvas_deliver)`,
    'Canvas holds full reports; keep chat to a 1-3 sentence brief (card title, decisions/next steps):',
    '- Primary -> kind: "rich" + canvas_rich_patch (kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/sketch) + type: "sketch": reuse: append_items (upsert id, from->to, gray/dashed, faded) + append_block, layout: "stack" 560-640 (no cramming/default rect stacks), columns: 2, group, ellipse+fill: true. Field: sketch(id,kind,x,y,w,h,text,label,color,fill), callout(title,text,tone).',
    '- PR -> kind: "pr" (branch, CI, diff, checklist).',
    '- Graph -> kind: "graph" + canvas_graph_patch: rejected/refutes or mesh (verified/rejected/decided, fileRef, evidence, blocks).',
    '- Docs -> kind: "rich" (media_compare slider/gallery), kind: "html", kind: "markdown".',
    '- Monitor -> canvas_deliver (liveProposal+acpFeedback). Q&A -> reply directly in text.',
    'Substance: Show substance, not activity; decisions/next steps only, no raw IDs (pivot-115).',
    'Language (en-US): user text en-US; code/paths verbatim.',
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
