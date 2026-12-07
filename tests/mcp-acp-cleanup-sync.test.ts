import { describe, expect, it, vi } from 'vitest';
import {
  deriveAcpLineageGraph,
  formatParentLineageBadgeCopy,
  isActiveVisibleAcpSession,
  resolveParentCardInfo,
} from '../src/canvas-runtime/acpLineage';
import type { AcpSessionCardRecord, CanvasInfo } from '../src/generated/protocol';
import { dispatchHubSystemEvent } from '../src/hooks/useBusEvents';
import { buildDefaultAcpContextPrompt } from '../src/theme/agentConfig';

function makeSession(overrides: Partial<AcpSessionCardRecord>): AcpSessionCardRecord {
  return {
    sessionId: 'acp-1',
    canvasId: 'default',
    title: 'Worker',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 380,
    h: 280,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: null,
    availableModels: [],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('MCP acp_archive / acp_delete frontend sync & lineage degradation', () => {
  it('reloads ACP sessions when hub.acp.updated fires for archived and deleted actions', async () => {
    for (const action of ['archived', 'deleted'] as const) {
      const loadAcpSessions = vi.fn().mockResolvedValue(undefined);
      const handled = await dispatchHubSystemEvent(
        {
          topic: 'hub.acp.updated',
          payload: { action, sessionId: 'acp-expired', canvasId: 'default' },
          source: action === 'archived' ? 'mcp:acp_archive' : 'mcp:acp_delete',
          ts: 4200,
        },
        {
          applyHitlSnapshot: vi.fn(),
          loadCanvases: vi.fn().mockResolvedValue(undefined),
          loadWidgets: vi.fn().mockResolvedValue(undefined),
          loadAcpSessions,
          refreshNotificationData: vi.fn().mockResolvedValue(undefined),
        },
      );

      expect(handled).toBe(true);
      expect(loadAcpSessions).toHaveBeenCalledTimes(1);
    }
  });

  it('degrades child lineage cleanly when parent session is archived or deleted', () => {
    const canvases: CanvasInfo[] = [
      { id: 'default', name: 'Main', sortOrder: 0 },
    ];
    const parentArchived = makeSession({
      sessionId: 'acp-parent',
      title: 'Coordinator',
      visible: false,
      archived: true,
      archivedAt: 2000,
    });
    const child = makeSession({
      sessionId: 'acp-child',
      title: 'Worker Child',
      parentSessionId: 'acp-parent',
    });

    // When parent is archived, active lineage graph drops edge and badge degrades to archived
    expect(isActiveVisibleAcpSession(parentArchived)).toBe(false);
    const archivedGraph = deriveAcpLineageGraph([parentArchived, child], 'default');
    expect(archivedGraph.edges).toHaveLength(0);
    const archivedInfo = resolveParentCardInfo(child, [parentArchived, child], canvases, 'default', 'en-US');
    expect(archivedInfo?.status).toBe('archived');
    expect(archivedInfo?.clickable).toBe(false);
    expect(formatParentLineageBadgeCopy(archivedInfo!, 'en-US').label).toContain('Coordinator');

    // When parent is deleted (absent from sessions list), lineage graph stays empty and badge degrades to missing
    const missingGraph = deriveAcpLineageGraph([child], 'default');
    expect(missingGraph.edges).toHaveLength(0);
    const missingInfo = resolveParentCardInfo(child, [child], canvases, 'default', 'en-US');
    expect(missingInfo?.status).toBe('missing');
    expect(missingInfo?.clickable).toBe(false);
    expect(missingInfo?.parentSession).toBeNull();
    expect(formatParentLineageBadgeCopy(missingInfo!, 'en-US').label.length).toBeGreaterThan(0);
  });

  it('keeps default ACP context prompt <= 3 lines while exposing acp_archive and acp_delete', () => {
    const prompt = buildDefaultAcpContextPrompt({
      canvasId: 'default',
      activeCanvasId: 'default',
      sessionId: 'acp-1',
    });
    expect(prompt.split('\n').length).toBeLessThanOrEqual(3);
    expect(prompt).toContain('acp_archive');
    expect(prompt).toContain('acp_delete');
  });
});
