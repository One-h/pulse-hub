export interface DetectedAcpAgent {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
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
