import type { RendererKind } from '../generated/protocol';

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

export function buildAutoDeliverArtifactsGuidance(sessionId: string): string {
  const sid = collapseSingleLineCoord(sessionId, 'acp-session');
  return [
    `Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: "${sid}"; pass to canvas_deliver)`,
    'Route each task to its clearest canvas card:',
    '- Linear tasks/releases/QA -> kind: "rich" (timeline + progress + checklist/status_grid).',
    '- Bug triage/root-cause/exploration -> kind: "graph" (causal edges, verified/rejected branches, fileRef & evidence; patch via canvas_graph_patch).',
    '- Perf/CI benchmarks & comparisons -> kind: "rich" (kpi + bar_chart + table/sparkline) or kind: "html" chart.',
    '- UI changes/visual QA/prototypes -> kind: "rich" (media_compare slider/gallery) or kind: "html" prototype.',
    '- Architecture/module data flow -> kind: "graph" (subsystem groups & decided nodes) or kind: "html" diagram.',
    '- Code delivery/PR review -> kind: "pr" (branch, CI, diff stats, checklist).',
    '- Multi-angle report -> kind: "rich" (tabs with KPI/table overview) or kind: "markdown" when prose fits.',
    '- Quick Q&A/simple lookup -> reply directly in text.',
  ].join('\n');
}

export function buildDefaultAcpContextPrompt(acpContext: AcpPromptContext): string {
  const cardCanvasId = collapseSingleLineCoord(
    acpContext.canvasId?.trim() ? acpContext.canvasId : acpContext.activeCanvasId,
    'default',
  );
  const activeCanvasId = collapseSingleLineCoord(acpContext.activeCanvasId, cardCanvasId);
  const sessionId = collapseSingleLineCoord(acpContext.sessionId, 'acp-session');
  const lines = [
    '[Pulse Hub Context]',
    `canvasId: ${cardCanvasId} | activeCanvasId: ${activeCanvasId} | sessionId: ${sessionId}`,
    'MCP tools: acp_list, acp_read, acp_spawn, acp_send, acp_archive, acp_delete, canvas_context, canvas_deliver, canvas_graph_patch, canvas_graph_read, ui_ask.',
  ];
  if (acpContext.autoDeliverArtifacts) {
    lines.push(buildAutoDeliverArtifactsGuidance(sessionId));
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
    ? `\n- activeCanvasId: ${acpContext.activeCanvasId}\n- sessionId: ${acpContext.sessionId}`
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
