import { describe, expect, it, vi } from 'vitest';
import {
  buildAutoDeliverArtifactsGuidance,
  buildDefaultAcpContextPrompt,
} from '@features/agent/model/agentConfig';
import {
  collectToolGroupArtifactRefs,
  extractTimelineArtifactRef,
} from '@features/agent/timeline/model/acpTimelineArtifactLink';
import { parseNewArtifactDeliveryEvent } from '@features/artifacts/model/offscreenArtifactLocate';
import { dispatchHubSystemEvent } from '../src/app/useBusEvents';
import { getDictionary } from '@shared/i18n';

describe('Issue #259: canvas_rich_patch, Routing Guidance & Artifacts Toggle Copy (Tier 1)', () => {
  it('applies hub.widget.updated rich patch in place without calling loadWidgets when widget is known', async () => {
    const loadWidgets = vi.fn(async () => {});
    const applyWidgetPatch = vi.fn(() => true);

    const patchedState = {
      title: 'Rollout Brief',
      badge: '根因已定位',
      badgeTone: 'success',
      blocks: [{ type: 'kpi', id: 'kpi-p95', label: 'P95', value: '48ms', tone: 'success' }],
    };

    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.widget.updated',
        source: 'mcp:canvas_rich_patch',
        ts: 1700000002000,
        payload: {
          widgetId: 'com.pulsehub.artifact.rollout-brief',
          artifactId: 'rollout-brief',
          kind: 'rich',
          version: 2,
          updatedAt: 1700000002000,
          updated: true,
          patched: true,
          appliedOps: 2,
          blockCount: 1,
          state: patchedState,
        },
      },
      {
        applyHitlSnapshot: () => {},
        applyWidgetPatch,
        loadCanvases: async () => {},
        loadWidgets,
        refreshNotificationData: async () => {},
      },
    );

    expect(handled).toBe(true);
    expect(applyWidgetPatch).toHaveBeenCalledTimes(1);
    expect(applyWidgetPatch).toHaveBeenCalledWith(
      'com.pulsehub.artifact.rollout-brief',
      patchedState,
      { version: 2, updatedAt: 1700000002000 },
    );
    expect(loadWidgets).not.toHaveBeenCalled();
  });

  it('falls back to loadWidgets when applyWidgetPatch returns false for an unloaded widget', async () => {
    const loadWidgets = vi.fn(async () => {});
    const applyWidgetPatch = vi.fn(() => false);

    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.widget.updated',
        source: 'mcp:canvas_rich_patch',
        ts: 1700000003000,
        payload: {
          widgetId: 'com.pulsehub.artifact.unloaded-brief',
          artifactId: 'unloaded-brief',
          kind: 'rich',
          version: 2,
          updated: true,
          patched: true,
          state: { title: 'Unloaded', blocks: [] },
        },
      },
      {
        applyHitlSnapshot: () => {},
        applyWidgetPatch,
        loadCanvases: async () => {},
        loadWidgets,
        refreshNotificationData: async () => {},
      },
    );

    expect(handled).toBe(true);
    expect(applyWidgetPatch).toHaveBeenCalledTimes(1);
    expect(loadWidgets).toHaveBeenCalledTimes(1);
  });

  it('does not trigger offscreen new-delivery toast for in-place canvas_rich_patch broadcasts', () => {
    const parsed = parseNewArtifactDeliveryEvent({
      topic: 'hub.widget.updated',
      source: 'mcp:canvas_rich_patch',
      ts: 1700000004000,
      payload: {
        widgetId: 'com.pulsehub.artifact.rollout-brief',
        artifactId: 'rollout-brief',
        kind: 'rich',
        version: 2,
        updated: true,
        patched: true,
      },
    });
    expect(parsed).toBeNull();
  });

  it('recognizes and deduplicates canvas_rich_patch calls in ACP timeline artifact links', () => {
    const richPatchRef = extractTimelineArtifactRef({
      title: 'mcp__pulse-hub__canvas_rich_patch',
      status: 'completed',
      rawInput: {
        artifactId: 'rollout-brief',
        ops: [{ op: 'update_block', blockId: 'kpi-p95', patch: { value: '48ms' } }],
      },
      rawOutput: {
        ok: true,
        widgetId: 'com.pulsehub.artifact.rollout-brief',
        artifactId: 'rollout-brief',
        title: '灰度发布追踪',
        version: 2,
        appliedOps: 1,
        blockCount: 4,
      },
    });
    expect(richPatchRef).toMatchObject({
      toolKind: 'canvas_rich_patch',
      widgetId: 'com.pulsehub.artifact.rollout-brief',
      artifactId: 'rollout-brief',
      artifactKind: 'rich',
      title: '灰度发布追踪',
      version: 2,
    });

    const refs = collectToolGroupArtifactRefs([
      {
        title: 'canvas_deliver',
        status: 'completed',
        rawInput: { artifactId: 'rollout-brief', kind: 'rich', title: '灰度发布追踪' },
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.rollout-brief',
          artifactId: 'rollout-brief',
          canvasId: 'default',
          version: 1,
        },
      },
      {
        title: 'canvas_rich_patch',
        status: 'completed',
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.rollout-brief',
          artifactId: 'rollout-brief',
          version: 2,
          appliedOps: 2,
          blockCount: 5,
        },
      },
    ]);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      toolKind: 'canvas_deliver',
      widgetId: 'com.pulsehub.artifact.rollout-brief',
      version: 2,
      canvasId: 'default',
    });
  });

  it('includes canvas_rich_patch in [Pulse Hub Context] and localized routing guidance within budget', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const ctx = buildDefaultAcpContextPrompt({
        activeCanvasId: 'default',
        canvasId: 'github-dev-flow',
        sessionId: 'acp-259',
        autoDeliverArtifacts: false,
        locale,
      });
      expect(ctx.split('\n').length).toBeLessThanOrEqual(3);
      expect(ctx).toContain('canvas_rich_patch');

      const guidance = buildAutoDeliverArtifactsGuidance('acp-259', locale);
      expect(guidance).toContain('canvas_rich_patch');
      expect(guidance).toContain('kind: "rich"');
      expect(guidance).toContain('kind: "pr"');
      expect(guidance).toContain('kind: "graph"');
      expect(guidance.length).toBeLessThanOrEqual(1100);
    }
  });

  it('upgrades ACP auto-deliver toggle copy to 「产物交付」 / Artifacts without legacy graph-only wording', () => {
    const zh = getDictionary('zh-CN');
    expect(zh.acpSession.autoDeliverShortLabel).toBe('产物交付');
    expect(zh.acpSession.autoDeliverFormLabel).toBe('产物交付');
    expect(zh.acpSession.autoDeliverFullLabel).toBe('自动产物交付');
    expect(zh.acpSession.autoDeliverShortLabel).not.toContain('图谱交付');
    expect(zh.acpSession.autoDeliverFormLabel).not.toContain('图谱交付');
    expect(zh.agentTab.autoDeliverDevTip).toContain('canvas_rich_patch');

    const en = getDictionary('en-US');
    expect(en.acpSession.autoDeliverShortLabel).toBe('Artifacts');
    expect(en.acpSession.autoDeliverFormLabel).toBe('Artifacts');
    expect(en.acpSession.autoDeliverFullLabel).toBe('Auto-Deliver Artifacts');
    expect(en.agentTab.autoDeliverDevTip).toContain('canvas_rich_patch');

    // Non-developer copy must stay jargon-free
    for (const dict of [zh, en]) {
      for (const label of [
        dict.acpSession.autoDeliverShortLabel,
        dict.acpSession.autoDeliverFormLabel,
        dict.acpSession.autoDeliverFullLabel,
        dict.acpSession.autoDeliverOnTitle,
        dict.acpSession.autoDeliverOffTitle,
        dict.agentTab.autoDeliverTitle,
        dict.agentTab.autoDeliverDesc,
        dict.agentTab.autoDeliverTip,
      ]) {
        expect(label).not.toContain('canvas_rich_patch');
        expect(label).not.toContain('canvas_deliver');
        expect(label).not.toContain('MCP');
        expect(label).not.toContain('ACP');
      }
    }
  });
});
