import { describe, expect, it } from 'vitest';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { isAcpObserverSessionId } from '@features/agent/timeline/model/acp-timeline/types';
import { enUSAcp } from '@shared/i18n/locales/en-US/acp';
import { enUSSettings } from '@shared/i18n/locales/en-US/settings';
import { zhCNAcp } from '@shared/i18n/locales/zh-CN/acp';
import { zhCNSettings } from '@shared/i18n/locales/zh-CN/settings';
import {
  DEFAULT_CANVAS_OBSERVER_SETTINGS,
  normalizeCanvasObserverSettings,
} from '@shared/config/desktopSettings';

const FORBIDDEN_DEFAULT_JARGON = [
  'canvasObserver',
  'lastObservedSeq',
  'X-Pulse-Hub-Role',
  'minToolCalls',
  'minDurationSec',
  'throttleSec',
  'maxUpdatesPerTurn',
  'observer_zero_write',
  'ACP',
  'MCP',
];

describe('L1: Sidecar Visual Observer Settings, Reducer & UI Copy Guardrails (Issue #313)', () => {
  it('normalizes CanvasObserverSettings with defaults, string trimming, and safe clamping', () => {
    expect(normalizeCanvasObserverSettings(undefined)).toEqual(DEFAULT_CANVAS_OBSERVER_SETTINGS);
    expect(
      normalizeCanvasObserverSettings({
        enabled: true,
        engine: '  codex ',
        model: '   ',
        thoughtLevel: ' low ',
        minToolCalls: 99,
        minDurationSec: 0,
        throttleSec: 999,
        maxUpdatesPerTurn: 100,
      }),
    ).toEqual({
      enabled: true,
      engine: 'codex',
      model: null,
      thoughtLevel: 'low',
      minToolCalls: 20,
      minDurationSec: 1,
      throttleSec: 300,
      maxUpdatesPerTurn: 30,
    });
  });

  it('reduces observerStatusChanged events deterministically without mutating timeline', () => {
    const initial = createInitialAcpRuntimeState('running');
    const observing = reduceAcpEvent(initial, {
      sessionId: 'acp-main-1',
      kind: 'observerStatusChanged',
      status: 'observing',
      updateCount: 2,
      lastObservedSeq: 9,
      engine: 'codex',
      model: 'gpt-5.4-mini',
    });
    expect(observing.observerStatus).toBe('observing');
    expect(observing.observerUpdateCount).toBe(2);
    expect(observing.observerLastObservedSeq).toBe(9);
    expect(observing.observerEngine).toBe('codex');
    expect(observing.observerModel).toBe('gpt-5.4-mini');
    expect(observing.items).toEqual([]);

    const errored = reduceAcpEvent(observing, {
      sessionId: 'acp-main-1',
      kind: 'observerStatusChanged',
      status: 'error',
      message: 'Transient timeout',
    });
    expect(errored.observerStatus).toBe('error');
    expect(errored.observerLastError).toBe('Transient timeout');

    const paused = reduceAcpEvent(errored, {
      sessionId: 'acp-main-1',
      kind: 'observerStatusChanged',
      status: 'paused',
      paused: true,
    });
    expect(paused.observerStatus).toBe('paused');
    expect(paused.observerLastError).toBeNull();
  });

  it('identifies background observer session IDs reliably', () => {
    expect(isAcpObserverSessionId('acp-observer-acp-1234')).toBe(true);
    expect(isAcpObserverSessionId('  acp-observer-drawer ')).toBe(true);
    expect(isAcpObserverSessionId('acp-1234')).toBe(false);
    expect(isAcpObserverSessionId(null)).toBe(false);
  });

  it('keeps default non-developer zh-CN and en-US observer UI copy free of internal protocol jargon', () => {
    const zhNonDevValues = [
      zhCNSettings.agentTab.canvasObserver.title,
      zhCNSettings.agentTab.canvasObserver.desc,
      zhCNSettings.agentTab.canvasObserver.tip,
      zhCNSettings.agentTab.canvasObserver.engineLabel,
      zhCNSettings.agentTab.canvasObserver.modelLabel,
      zhCNSettings.agentTab.canvasObserver.thoughtLevelLabel,
      zhCNSettings.agentTab.canvasObserver.thresholdsSummary,
      zhCNSettings.agentTab.canvasObserver.minToolCallsLabel,
      zhCNSettings.agentTab.canvasObserver.minDurationSecLabel,
      zhCNSettings.agentTab.canvasObserver.throttleSecLabel,
      zhCNSettings.agentTab.canvasObserver.maxUpdatesPerTurnLabel,
      zhCNAcp.acpSession.observer.drawingLabel,
      zhCNAcp.acpSession.observer.pausedLabel,
      zhCNAcp.acpSession.observer.readyLabel,
      zhCNAcp.acpSession.observer.drawingTitle,
      zhCNAcp.acpSession.observer.pausedTitle,
    ];
    const enNonDevValues = [
      enUSSettings.agentTab.canvasObserver.title,
      enUSSettings.agentTab.canvasObserver.desc,
      enUSSettings.agentTab.canvasObserver.tip,
      enUSSettings.agentTab.canvasObserver.engineLabel,
      enUSSettings.agentTab.canvasObserver.modelLabel,
      enUSSettings.agentTab.canvasObserver.thoughtLevelLabel,
      enUSSettings.agentTab.canvasObserver.thresholdsSummary,
      enUSSettings.agentTab.canvasObserver.minToolCallsLabel,
      enUSSettings.agentTab.canvasObserver.minDurationSecLabel,
      enUSSettings.agentTab.canvasObserver.throttleSecLabel,
      enUSSettings.agentTab.canvasObserver.maxUpdatesPerTurnLabel,
      enUSAcp.acpSession.observer.drawingLabel,
      enUSAcp.acpSession.observer.pausedLabel,
      enUSAcp.acpSession.observer.readyLabel,
      enUSAcp.acpSession.observer.drawingTitle,
      enUSAcp.acpSession.observer.pausedTitle,
    ];

    for (const copy of [...zhNonDevValues, ...enNonDevValues]) {
      for (const jargon of FORBIDDEN_DEFAULT_JARGON) {
        expect(copy).not.toContain(jargon);
      }
    }
  });
});
