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
      `自动交付画布产物：已开启（sourceSessionId: "${sid}"）`,
      '职责分工：画布卡片完整呈现过程与结果；对话极简导读（1–3 句结论、卡片标题、待决策事项或下一步）：',
      '- 主力 -> kind: "rich" + canvas_rich_patch（kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/sketch）+ type: "sketch"：append_items 按 id 续画（from->to、gray/dashed、faded: true）+ append_block；layout: "stack"/560–640（勿硬压缩在同一张横图里，禁 default 无填充叠叠乐），columns: 2，group 分区，ellipse+fill 重点。sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) 示例 {"id":"ok","kind":"rect","label":"结论","text":"...","color":"green","fill":true}；callout(title,text,tone)。',
      '- 代码 -> kind: "pr"。图谱 -> kind: "graph" + canvas_graph_patch：仅多分支/证伪（rejected/refutes）用（verified/rejected/decided、fileRef、evidence、blocks）。',
      '- 文档 -> kind: "rich"（media_compare slider/gallery）、kind: "html"、kind: "markdown"：优先落盘 .md/.html 传 sourcePath 省 content。',
      '- 监控 -> canvas_deliver（liveProposal+acpFeedback）。问答 -> 直接用文本回复。',
      '内容铁律：只画实质结论，禁工具流水账（不列 rg/文件/重试），按语义分色，禁内部 id（pivot-115）作标题。',
      '语言对齐（zh-CN）：中文输出，路径/代码保持原文。',
    ].join('\n');
  }
  return [
    `Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: "${sid}")`,
    'Canvas holds full reports; chat = 1-3 sentence brief (card title, decisions/next steps):',
    '- Primary -> kind: "rich" + canvas_rich_patch (kpi/bar_chart/table/sparkline/timeline/progress/checklist/status_grid/tabs/sketch) + type: "sketch": append_items(id,from->to,gray,faded)+append_block, layout: "stack" 560-640 (no cramming), columns: 2, group, ellipse+fill. sketch(id,kind,x,y,w,h,text,label,color,fill) color(blue|teal|green|orange|red|violet|yellow|pink|gray) {"id":"ok","kind":"rect","label":"OK","text":"...","color":"green","fill":true}; callout(title,text,tone).',
    '- PR -> kind: "pr". Graph -> kind: "graph" + canvas_graph_patch: rejected/refutes, mesh (verified/rejected/decided, fileRef, evidence, blocks).',
    '- Docs -> kind: "rich" (media_compare slider/gallery), kind: "html", kind: "markdown": .md/.html sourcePath.',
    '- Monitor -> canvas_deliver (liveProposal+acpFeedback). Q&A -> reply directly in text.',
    'Show substance, not activity; semantic colors; no raw IDs (pivot-115).',
    'Language (en-US): en-US text.',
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
