import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactSeriesSnapshot, NotificationRule, ScheduledTrigger } from '@contracts';
import { MAX_ARTIFACT_SERIES_SNAPSHOTS } from '@contracts';
import { getDictionary } from '@shared/i18n';
import {
  buildMetricTrendsFromSnapshots,
  buildSeriesPlotGeometry,
  formatSeriesDelta,
  formatSeriesValue,
  resolveDeltaTone,
} from '../src/features/artifacts/series/model/artifactSeries';
import {
  ensureArtifactSeriesCountRequested,
  getArtifactViewMode,
  getCachedArtifactSeriesCount,
  resetArtifactSeriesStoresForTests,
  setArtifactViewMode,
} from '../src/features/artifacts/series/model/seriesHistory';
import { artifactsBusHandlers } from '../src/features/artifacts/busHandlers';
import {
  buildQuickBoundNotificationRule,
  createDraftFromTrigger,
} from '../src/features/notifications/model/scheduledTriggers';
import {
  createDraftFromRule,
  draftToRule,
} from '../src/features/notifications/settings/notifications/ruleDraft';
import {
  previewAppendArtifactSeriesSnapshot,
  previewArtifactSeriesCounts,
  previewArtifactSeriesHistoryRead,
  previewLoadBaselineContextForSchedule,
} from '../src/platform/preview/previewSeriesHandlers';
import { previewSaveNotificationRule } from '../src/platform/preview/previewNotificationHandlers';
import {
  previewSaveScheduledTrigger,
  previewTestFireScheduledTrigger,
} from '../src/platform/preview/previewScheduleHandlers';
import { readArtifactSeriesCounts } from '@platform/api/rich';

vi.mock('@platform/api/rich', () => ({
  readRichArtifactHistoryMeta: vi.fn(),
  readRichArtifactStep: vi.fn(),
  readArtifactSeriesCounts: vi.fn(),
  readArtifactSeriesHistory: vi.fn(),
}));

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage },
  });
}

describe('Time-series deliverables models, batching, preview, and i18n', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    resetArtifactSeriesStoresForTests();
    vi.clearAllMocks();
  });

  it('formats values, deltas, tones, and SVG plot geometry cleanly', () => {
    expect(formatSeriesValue(94.5, '%')).toBe('94.5%');
    expect(formatSeriesValue(12, 'prs')).toBe('12 prs');
    expect(formatSeriesValue(8.0, null)).toBe('8');
    expect(formatSeriesDelta({ abs: 2, percent: 25 }, null)).toBe('+2 (+25%)');
    expect(formatSeriesDelta({ abs: -3.5, percent: -10.5 }, '%')).toBe('-3.5% (-10.5%)');
    expect(formatSeriesDelta({ abs: 4, percent: null }, null)).toBe('+4');
    expect(resolveDeltaTone({ abs: 1, percent: 10 })).toBe('up');
    expect(resolveDeltaTone({ abs: -1, percent: -10 })).toBe('down');
    expect(resolveDeltaTone({ abs: 0, percent: 0 })).toBe('flat');

    const snapshots: ArtifactSeriesSnapshot[] = [
      {
        seq: 1,
        seriesKey: 'daily',
        artifactId: 'daily',
        widgetId: 'com.pulsehub.artifact.daily',
        version: 1,
        title: 'Daily Check',
        summary: 'Day 1',
        metrics: [{ key: 'kpi:ci', label: 'CI', value: 80, unit: '%', kind: 'progress' }],
        recordedAt: 1_700_000_000_000,
      },
      {
        seq: 2,
        seriesKey: 'daily',
        artifactId: 'daily',
        widgetId: 'com.pulsehub.artifact.daily',
        version: 2,
        title: 'Daily Check',
        summary: 'Day 2',
        metrics: [{ key: 'kpi:ci', label: 'CI', value: 96, unit: '%', kind: 'progress' }],
        recordedAt: 1_700_086_400_000,
      },
    ];
    const trends = buildMetricTrendsFromSnapshots(snapshots);
    expect(trends).toHaveLength(1);
    expect(trends[0].delta).toEqual({ abs: 16, percent: 20 });

    const geom = buildSeriesPlotGeometry(trends[0].points ?? [], 200, 50, 8, 6);
    expect(geom).not.toBeNull();
    expect(geom!.points).toHaveLength(2);
    expect(geom!.linePoints.length).toBeGreaterThan(0);
    expect(geom!.areaPoints.length).toBeGreaterThan(0);
  });

  it('coalesces series count checks into a single batch IPC call and updates on bus events', async () => {
    vi.mocked(readArtifactSeriesCounts).mockResolvedValue([
      { seriesKey: 'art-a', snapshotCount: 5, latestRecordedAt: 100 },
      { seriesKey: 'art-b', snapshotCount: 1, latestRecordedAt: 200 },
    ]);

    ensureArtifactSeriesCountRequested('art-a');
    ensureArtifactSeriesCountRequested('art-b');
    ensureArtifactSeriesCountRequested('art-c');
    await Promise.resolve();
    await Promise.resolve();

    expect(readArtifactSeriesCounts).toHaveBeenCalledTimes(1);
    expect(readArtifactSeriesCounts).toHaveBeenCalledWith({
      seriesKeys: ['art-a', 'art-b', 'art-c'],
    });
    expect(getCachedArtifactSeriesCount('art-a')).toBe(5);
    expect(getCachedArtifactSeriesCount('art-b')).toBe(1);
    expect(getCachedArtifactSeriesCount('art-c')).toBe(0);

    // Bus update immediately bumps cached count without extra IPC
    artifactsBusHandlers.onWidgetUpdatedSignal(
      {
        topic: 'hub.widget.updated',
        ts: 300,
        source: 'mcp:canvas_deliver',
        payload: { artifactId: 'art-b', seriesKey: 'art-b', seriesSnapshotCount: 2 },
      },
      { loadWidgets: async () => {} },
    );
    expect(getCachedArtifactSeriesCount('art-b')).toBe(2);
    expect(readArtifactSeriesCounts).toHaveBeenCalledTimes(1);

    setArtifactViewMode('com.pulsehub.artifact.art-a', 'trend');
    expect(getArtifactViewMode('com.pulsehub.artifact.art-a')).toBe('trend');
    setArtifactViewMode('com.pulsehub.artifact.art-a', 'latest');
    expect(getArtifactViewMode('com.pulsehub.artifact.art-a')).toBe('latest');
  });

  it('round-trips baseline toggle in schedule and notification rule drafts', () => {
    const trigger: ScheduledTrigger = {
      id: 'sched-1',
      name: 'Morning Brief',
      enabled: true,
      topic: 'schedule.sched-1',
      payloadJson: {},
      scheduleKind: 'daily_time',
      scheduleExpr: '09:00',
      timezone: 'local',
      missedPolicy: 'skip',
    };
    const linkedRule: NotificationRule = {
      id: 'rule-sched-1',
      name: 'Schedule · Morning Brief',
      enabled: true,
      topic: 'schedule.sched-1',
      matchMode: 'all',
      conditions: [],
      forSec: 0,
      cooldownSec: 0,
      dedupTtlSec: 0,
      actions: {
        routeToAcpSession: {
          enabled: true,
          targetSessionId: 'acp-1',
          promptTemplate: 'Run brief',
          includePreviousBaseline: true,
          baselineSeriesKey: 'daily-brief',
        },
      },
      createdAt: 0,
      updatedAt: 0,
    };

    const schedDraft = createDraftFromTrigger(trigger, linkedRule, 'zh-CN');
    expect(schedDraft.quickBindIncludeBaseline).toBe(true);
    expect(schedDraft.quickBindBaselineSeriesKey).toBe('daily-brief');
    const rebuiltRule = buildQuickBoundNotificationRule(trigger, schedDraft, linkedRule, 'zh-CN');
    expect(rebuiltRule.actions?.routeToAcpSession?.includePreviousBaseline).toBe(true);
    expect(rebuiltRule.actions?.routeToAcpSession?.baselineSeriesKey).toBe('daily-brief');

    const ruleDraft = createDraftFromRule(linkedRule, '', 'en-US');
    expect(ruleDraft.acpIncludeBaseline).toBe(true);
    expect(ruleDraft.acpBaselineSeriesKey).toBe('daily-brief');
    const roundTrip = draftToRule(ruleDraft, 'en-US');
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.rule.actions?.routeToAcpSession?.includePreviousBaseline).toBe(true);
      expect(roundTrip.rule.actions?.routeToAcpSession?.baselineSeriesKey).toBe('daily-brief');
    }
  });

  it('prunes preview series snapshots beyond 60 periods and injects baseline context on test-fire', () => {
    for (let i = 1; i <= 63; i += 1) {
      previewAppendArtifactSeriesSnapshot({
        seriesKey: 'preview-brief',
        artifactId: 'preview-brief',
        widgetId: 'com.pulsehub.artifact.preview-brief',
        scheduleId: 'sched-preview',
        version: i,
        title: 'Daily Repo Digest',
        summary: `Run #${i}`,
        metrics: [
          { key: 'kpi:open-prs', label: 'Open PRs', value: i, unit: null, kind: 'kpi' },
        ],
        recordedAt: 1_700_000_000_000 + i * 86_400_000,
      });
    }

    const counts = previewArtifactSeriesCounts(['preview-brief', 'other']);
    expect(counts).toHaveLength(1);
    expect(counts[0].snapshotCount).toBe(MAX_ARTIFACT_SERIES_SNAPSHOTS);

    const history = previewArtifactSeriesHistoryRead({ artifactId: 'preview-brief', limit: 7 });
    expect(history.totalSnapshots).toBe(MAX_ARTIFACT_SERIES_SNAPSHOTS);
    expect(history.snapshots).toHaveLength(7);
    expect(history.snapshots?.[0].version).toBe(57);
    expect(history.snapshots?.[6].version).toBe(63);
    expect(history.metricTrends?.[0].delta?.abs).toBe(1);

    const baseline = previewLoadBaselineContextForSchedule('sched-preview', null, 800);
    expect(baseline).toContain('[Previous Baseline]');
    expect(baseline).toContain('Open PRs: 63');

    const saved = previewSaveScheduledTrigger({
      id: 'sched-preview',
      name: 'Digest',
      enabled: true,
      topic: 'schedule.sched-preview',
      payloadJson: {},
      scheduleKind: 'daily_time',
      scheduleExpr: '09:00',
      timezone: 'local',
      missedPolicy: 'skip',
    });
    previewSaveNotificationRule({
      id: 'rule-preview-baseline',
      name: 'Digest Route',
      enabled: true,
      topic: saved.topic ?? 'schedule.sched-preview',
      matchMode: 'all',
      conditions: [],
      forSec: 0,
      cooldownSec: 0,
      dedupTtlSec: 0,
      actions: {
        routeToAcpSession: {
          enabled: true,
          targetSessionId: 'acp-demo',
          promptTemplate: 'Summarize today.',
          includePreviousBaseline: true,
        },
      },
      createdAt: 0,
      updatedAt: 0,
    });
    const testFire = previewTestFireScheduledTrigger({ id: saved.id });
    expect(testFire.matchedRuleCount).toBe(1);
  });

  it('keeps default-mode UI copy free of internal jargon in zh-CN and en-US', () => {
    const banned = ['SQLite', 'MCP', 'ACP', 'routeToAcpSession', 'seriesKey', '0 FPS', 'Previous Baseline'];
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const dict = getDictionary(locale);
      const userFacing = [
        dict.artifactCard.trend.latestTabLabel,
        dict.artifactCard.trend.trendTabLabel,
        dict.artifactCard.trend.toggleToTrendTitle,
        dict.artifactCard.trend.toggleToLatestTitle,
        dict.artifactCard.trend.errorSummary,
        dict.artifactCard.trend.errorSuggestion,
        dict.schedulesTab.quickBindBaselineToggle,
        dict.schedulesTab.quickBindBaselineHint,
        dict.schedulesTab.baselineEnabledChip,
        dict.notificationsTab.acpIncludeBaselineLabel,
      ].join('\n');
      for (const word of banned) {
        expect(userFacing).not.toContain(word);
      }
      // Developer-mode strings may reveal technical details intentionally
      expect(dict.schedulesTab.quickBindBaselineToggleDev).toContain('[Previous Baseline]');
    }
  });
});
