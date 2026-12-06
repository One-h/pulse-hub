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
}

export function stripInjectedAcpPromptContext(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[Pulse Hub ')) {
    const marker = '\nUser request:';
    const idx = trimmed.lastIndexOf(marker);
    if (idx >= 0) {
      const tail = trimmed.slice(idx + marker.length).trim();
      if (tail.length > 0) {
        return tail;
      }
    }
  }
  return trimmed;
}

export function buildAcpSessionCardPrompt(
  instruction: string,
  acpContext: AcpPromptContext,
): string {
  const trimmed = instruction.trim();
  const cardCanvasId = acpContext.canvasId?.trim() || acpContext.activeCanvasId;
  const activeCanvasNameLine = acpContext.activeCanvasName?.trim()
    ? `\n- activeCanvasName: ${acpContext.activeCanvasName.trim()}`
    : '';
  return [
    '[Pulse Hub ACP Session Context]',
    `- activeCanvasId: ${acpContext.activeCanvasId}${activeCanvasNameLine}`,
    `- canvasId: ${cardCanvasId}`,
    `- sessionId: ${acpContext.sessionId}`,
    `- Cross-session awareness: When referencing peer sessions or work on any canvas, call MCP \`acp.list\` with \`{"excludeSessionId":"${acpContext.sessionId}"}\` (current canvas sessions appear first) and \`acp.read\` with \`{"sessionId":"..."}\` (pass \`includeToolCalls: true\` only when full tool logs are needed).`,
    '',
    `User request: ${trimmed}`,
  ].join('\n');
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
    const canvasId = acpContext.canvasId?.trim() || acpContext.activeCanvasId;
    const activeCanvasNameLine = acpContext.activeCanvasName?.trim()
      ? `\n- activeCanvasName: ${acpContext.activeCanvasName.trim()}`
      : '';
    return [
      '[Pulse Hub Workspace Context]',
      `- activeCanvasId: ${acpContext.activeCanvasId}${activeCanvasNameLine}`,
      `- canvasId: ${canvasId}`,
      `- sessionId: ${acpContext.sessionId}`,
      `- Awareness guide: Call MCP \`canvas.context\` for current widgets, \`acp.list\` with \`{"excludeSessionId":"${acpContext.sessionId}"}\` to list ACP sessions across canvases (current canvas pinned first), and \`acp.read\` with \`{"sessionId":"..."}\` to inspect another session transcript.`,
      '',
      `User request: ${trimmed}`,
    ].join('\n');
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
      ? `1. Call MCP \`widget.read\` with \`{"id":"${target.widgetId}"}\` to inspect the current manifest, logicJs, viewHtml, and state.`
      : `1. Call MCP \`widget.read\` with \`{"id":"${target.widgetId}"}\` to inspect the current manifest, logicJs, viewJs, and state.`;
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
    '3. Call MCP `widget.verify` with the updated `package` to verify static rules and live frontend sandbox execution (`passed: true`, `frameDurationMs <= 8`). If `runtimeError` is returned, fix the code and re-verify.',
    '4. Call MCP `widget.write` with the verified `package` to hot-update the widget on the canvas.',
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
