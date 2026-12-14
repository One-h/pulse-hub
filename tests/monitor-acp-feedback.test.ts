import { describe, expect, it } from 'vitest';
import {
  buildPreviewManagedFeedbackRules,
  deriveMonitorFeedbackPillState,
  formatFeedbackLastTime,
} from '@features/notifications';
import {
  describeArtifactFeedbackProposal,
  isArtifactFeedbackRuleId,
} from '@features/artifacts';
import {
  artifactFeedbackRuleId,
  isArtifactFeedbackRuleForWidget,
  normalizeAcpFeedbackList,
} from '@features/artifacts/model/artifactFeedback';
import type { AcpRoutingHistoryEntry, AcpSessionCardRecord, WidgetPackage } from '@contracts';
import { getDictionary } from '@shared/i18n';

const SAMPLE_SESSION: AcpSessionCardRecord = {
  sessionId: 'acp-release-1',
  canvasId: 'default',
  title: 'CI Release Agent',
  engine: 'claude',
  cwd: '/workspace/pulse-hub',
  x: 60,
  y: 80,
  w: 360,
  h: 260,
  visible: true,
  archived: false,
  archivedAt: null,
  zIndex: 1,
  pinned: false,
  status: 'idle',
  createdAt: 1000,
  updatedAt: 1000,
};

function makeMonitorPkg(liveStatus: 'pending_approval' | 'active' | 'static' = 'active'): WidgetPackage {
  return {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.artifact.ci-monitor',
      name: 'CI Pipeline Monitor',
      version: '0.1.0',
      author: 'acp:canvas_deliver',
      renderer: 'schema',
      defaultSize: { w: 420, h: 240 },
      topics: ['ci.pipeline'],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      artifact: {
        kind: 'rich',
        sourceSessionId: 'acp-release-1',
        artifactId: 'ci-monitor',
        version: 1,
        liveStatus,
        liveProposal: {
          summary: 'Track CI checks and report failures automatically.',
          sources: [{ id: 'ci-push', type: 'push', topic: 'ci.pipeline' }],
          acpFeedback: [
            {
              summary: 'Report failed CI checks immediately',
              conditions: [{ path: 'status', op: 'eq', value: 'failed' }],
              cooldownSec: 90,
              dedupKeyTemplate: '{{runId}}',
              dedupTtlSec: 300,
            },
          ],
        },
      },
    },
    logicJs: 'export function onEvent(_e, s) { return s; }',
    viewJs: 'export function render() { return false; }',
    viewHtml: null,
  };
}

describe('monitorFeedback domain helpers (Issue #293)', () => {
  it('normalizes single or array acpFeedback entries and matches deterministic rule IDs', () => {
    expect(normalizeAcpFeedbackList(undefined)).toEqual([]);
    expect(normalizeAcpFeedbackList({ summary: 'One' })).toHaveLength(1);
    expect(normalizeAcpFeedbackList([{ summary: 'A' }, { summary: 'B' }])).toHaveLength(2);

    const ruleId = artifactFeedbackRuleId('com.pulsehub.artifact.ci-monitor', 0);
    expect(ruleId).toBe('artifact-fb:com.pulsehub.artifact.ci-monitor:0');
    expect(isArtifactFeedbackRuleId(ruleId)).toBe(true);
    expect(isArtifactFeedbackRuleForWidget(ruleId, 'com.pulsehub.artifact.ci-monitor')).toBe(true);
    expect(isArtifactFeedbackRuleForWidget(ruleId, 'com.pulsehub.artifact.ci')).toBe(false);
    expect(isArtifactFeedbackRuleId('rule-user-123')).toBe(false);
  });

  it('produces jargon-free user summaries while isolating technical fields into devMeta', () => {
    const pkg = makeMonitorPkg('pending_approval');

    for (const locale of ['en-US', 'zh-CN'] as const) {
      const items = describeArtifactFeedbackProposal(pkg.manifest, [SAMPLE_SESSION], locale);
      expect(items).toHaveLength(1);
      const item = items[0];
      expect(item.targetSessionTitle).toBe('CI Release Agent');
      expect(item.triggerSummary).toBe('Report failed CI checks immediately');
      expect(item.cooldownSec).toBe(90);

      const userVisibleText = `${item.targetSessionTitle} ${item.triggerSummary} ${item.cooldownLabel}`;
      expect(userVisibleText).not.toContain('routeToAcpSession');
      expect(userVisibleText).not.toContain('dedupKeyTemplate');
      expect(userVisibleText).not.toContain('ci.pipeline');

      expect(item.devMeta).toContain('routeToAcpSession');
      expect(item.devMeta).toContain('topic=ci.pipeline');
      expect(item.devMeta).toContain('dedupKeyTemplate={{runId}}');
    }
  });

  it('builds deterministic managed rules and derives active, paused, and global_paused pill states', () => {
    const pkg = makeMonitorPkg('active');
    const rules = buildPreviewManagedFeedbackRules(pkg, true, 5000);
    expect(rules).toHaveLength(1);
    expect(rules[0].id).toBe('artifact-fb:com.pulsehub.artifact.ci-monitor:0');
    expect(rules[0].sourceWidgetId).toBe('com.pulsehub.artifact.ci-monitor');
    expect(rules[0].actions?.routeToAcpSession?.targetSessionId).toBe('acp-release-1');

    const history: AcpRoutingHistoryEntry[] = [
      {
        id: 'hist-1',
        ruleId: rules[0].id ?? 'artifact-fb:com.pulsehub.artifact.ci-monitor:0',
        ruleName: rules[0].name,
        topic: 'ci.pipeline',
        sourceWidgetId: pkg.manifest.id,
        targetSessionId: 'acp-release-1',
        targetSessionLabel: 'CI Release Agent',
        renderedPromptPreview: 'CI failed',
        status: 'delivered',
        routedAt: 10_000,
      },
    ];

    const activePill = deriveMonitorFeedbackPillState({
      manifest: pkg.manifest,
      notificationRules: rules,
      acpRoutingHistory: history,
      autoRoutingPaused: false,
      acpSessions: [SAMPLE_SESSION],
      locale: 'en-US',
    });
    expect(activePill).not.toBeNull();
    expect(activePill?.status).toBe('active');
    expect(activePill?.targetSessionTitle).toBe('CI Release Agent');
    expect(activePill?.targetSession?.sessionId).toBe('acp-release-1');
    expect(activePill?.lastRoutedAt).toBe(10_000);

    const globalPausedPill = deriveMonitorFeedbackPillState({
      manifest: pkg.manifest,
      notificationRules: rules,
      acpRoutingHistory: history,
      autoRoutingPaused: true,
      acpSessions: [SAMPLE_SESSION],
      locale: 'en-US',
    });
    expect(globalPausedPill?.status).toBe('global_paused');

    const pausedPill = deriveMonitorFeedbackPillState({
      manifest: pkg.manifest,
      notificationRules: [{ ...rules[0], enabled: false }],
      acpRoutingHistory: history,
      autoRoutingPaused: false,
      acpSessions: [SAMPLE_SESSION],
      locale: 'zh-CN',
    });
    expect(pausedPill?.status).toBe('paused');

    // Pending approval cards do not show the active canvas feedback pill
    const pendingPkg = makeMonitorPkg('pending_approval');
    expect(
      deriveMonitorFeedbackPillState({
        manifest: pendingPkg.manifest,
        notificationRules: [],
        acpRoutingHistory: [],
        autoRoutingPaused: false,
        acpSessions: [SAMPLE_SESSION],
      }),
    ).toBeNull();
  });

  it('formats relative feedback timestamps and bilingual timeline source labels', () => {
    expect(formatFeedbackLastTime(9_900, 'en-US', 10_000)).toBe('Sent just now');
    expect(formatFeedbackLastTime(10_000 - 5 * 60_000, 'en-US', 10_000)).toBe('Sent 5m ago');
    expect(formatFeedbackLastTime(9_900, 'zh-CN', 10_000)).toBe('刚刚回馈');
    expect(formatFeedbackLastTime(10_000 - 2 * 3600_000, 'zh-CN', 10_000)).toBe('2 小时前回馈');

    expect(
      getDictionary('zh-CN').artifactCard.live.feedbackTimelineSourceLabel('CI 监控卡'),
    ).toBe('来自监控卡：CI 监控卡');
    expect(
      getDictionary('en-US').artifactCard.live.feedbackTimelineSourceLabel('CI Monitor'),
    ).toBe('From Monitor: CI Monitor');
  });
});
