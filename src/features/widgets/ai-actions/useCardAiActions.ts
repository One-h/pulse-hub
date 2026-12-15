import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  adoptWidgetAiAction,
  cancelWidgetAiAction,
  startWidgetAiAction,
} from '@platform/api/widgets';
import { listenWidgetAiEvent } from '@platform/events/hostEvents';
import {
  type ActionExecutionOutcome,
  extractStructuredAiResult,
  validateAiActionSpec,
} from './aiActionRuntime';
import { resolveWidgetConfig } from '../catalog/configSchema';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { runLogicInSandbox } from '../sandbox/WorkerHost';
import {
  HUB_SYNTHETIC_TOPICS,
  type ActionSpec,
  type BusEvent,
  type DesktopSettings,
  type DetectedAcpAgent,
  type StartWidgetAiActionOutcome,
  type WidgetAiActionStreamEvent,
  type WidgetBundle,
} from '@contracts';
import { getWidgetAgentPort, type ActiveAgentSpec } from '../model/widgetPorts';
import type { AgentPreference } from '@shared/config/desktopSettings';
import type { ToastTone } from '@shared/ui/HudToast';
import { getDictionary, resolveWidgetActionLabel } from '@shared/i18n';
import type { WidgetRuntimeStore } from '../model/widgetRuntimeStore';
import type { PersistWidgetStateFn } from '../hooks/useWidgetStore';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface CardAiActionsCoordinatorPort {
  setRecentTopicEvent(topic: string, event: BusEvent): void;
  dispatchEventsToWidgets(
    events: BusEvent[],
    targetBundles: WidgetBundle[],
    persistInTauri: boolean,
  ): Promise<void>;
  registerHandler(
    name: 'executeAiAction',
    handler: (
      bundle: WidgetBundle,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => Promise<void>,
  ): () => void;
}

export interface CardAiRunState {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
  status: 'running' | 'completed' | 'cancelled' | 'error';
  phaseText: string;
  toolCalls: Array<{ title: string; status: string }>;
  thoughts: string;
  text: string;
  structured: unknown | null;
  error?: string;
  adopted: boolean;
  resultTopic?: string | null;
  resultTarget?: string | null;
  updatedAt: number;
}

export interface ActionAdoptSignal {
  seq: number;
  widgetId: string;
  actionId: string;
  cwd: string;
  text: string;
  structured: unknown | null;
  resultTopic?: string | null;
  resultTarget?: string | null;
}

export interface UseCardAiActionsParams {
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  resolveActiveAgentSpec?: (
    agents: DetectedAcpAgent[],
    pref: AgentPreference,
  ) => ActiveAgentSpec | null;
  persistWidgetState: PersistWidgetStateFn;
  coordinator: CardAiActionsCoordinatorPort;
  actionOutcomeSeqRef: React.MutableRefObject<number>;
  setLastActionOutcome: React.Dispatch<React.SetStateAction<ActionExecutionOutcome | null>>;
  setPendingAction: React.Dispatch<
    React.SetStateAction<{
      bundle: WidgetBundle;
      action: ActionSpec;
      payload?: Record<string, unknown>;
    } | null>
  >;
  showToast: (message: string, tone?: ToastTone) => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

export function useCardAiActions({
  bundlesRef,
  widgetRuntimeStore,
  configsRef,
  desktopSettingsRef,
  agents,
  agentPref,
  resolveActiveAgentSpec: resolveActiveAgentSpecProp,
  persistWidgetState,
  coordinator,
  actionOutcomeSeqRef,
  setLastActionOutcome,
  setPendingAction,
  showToast,
}: UseCardAiActionsParams) {
  const [runsByWidget, setRunsByWidget] = useState<Record<string, CardAiRunState>>({});
  const runsRef = useRef(runsByWidget);
  runsRef.current = runsByWidget;

  const [lastAdoptedAiAction, setLastAdoptedAiAction] = useState<ActionAdoptSignal | null>(null);
  const adoptSeqRef = useRef(0);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const agentPrefRef = useRef(agentPref);
  agentPrefRef.current = agentPref;
  const resolveActiveAgentSpecRef = useRef(resolveActiveAgentSpecProp);
  resolveActiveAgentSpecRef.current = resolveActiveAgentSpecProp;

  const refreshWidgetLogicAfterBackfill = useCallback(
    async (
      bundle: WidgetBundle,
      baseState: Record<string, unknown>,
      eventOverride?: BusEvent | null,
      persistInTauri = true,
    ) => {
      const widgetId = bundle.package.manifest.id;
      let nextState = baseState;
      if (bundle.package.logicJs) {
        const cfg = resolveWidgetConfig(
          bundle.package.manifest.configSchema,
          configsRef.current[widgetId] ?? bundle.config?.config ?? null,
        );
        const ev: BusEvent = eventOverride ?? {
          topic: (bundle.package.manifest.topics ?? [])[0] ?? HUB_SYNTHETIC_TOPICS.aiAction,
          payload: baseState,
          ts: Date.now(),
          source: 'ui:ai_action',
        };
        try {
          nextState = await runLogicInSandbox(bundle.package.logicJs, ev, baseState, cfg);
        } catch {
          nextState = baseState;
        }
      }
      widgetRuntimeStore.setState(widgetId, nextState);
      if (persistInTauri) {
        persistWidgetState(widgetId, nextState, { immediate: true });
      }
      return nextState;
    },
    [configsRef, persistWidgetState, widgetRuntimeStore],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void listenWidgetAiEvent<WidgetAiActionStreamEvent>((payload) => {
      if (!payload || typeof payload.widgetId !== 'string') return;

      setRunsByWidget((prev) => {
        const d = getDictionary();
        const cur = prev[payload.widgetId];
        if (cur && cur.runId !== payload.runId && payload.kind !== 'started') {
          return prev;
        }
        const matchedBundle = bundlesRef.current.find((b) => b.package.manifest.id === payload.widgetId);
        const matchedAction = (matchedBundle?.package.manifest.actions ?? []).find((a) => a.id === payload.actionId);
        const displayLabel =
          matchedBundle && matchedAction
            ? resolveWidgetActionLabel(matchedBundle.package.manifest, matchedAction)
            : payload.label;
        const base: CardAiRunState = cur ?? {
          runId: payload.runId,
          widgetId: payload.widgetId,
          actionId: payload.actionId,
          label: displayLabel,
          cwd: payload.cwd,
          status: 'running',
          phaseText: d.aiActions.phaseConnectingDefault,
          toolCalls: [],
          thoughts: '',
          text: '',
          structured: null,
          adopted: false,
          resultTopic: payload.resultTopic ?? null,
          resultTarget: payload.resultTarget ?? null,
          updatedAt: Date.now(),
        };

        if (payload.kind === 'started') {
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              runId: payload.runId,
              label: displayLabel,
              cwd: payload.cwd,
              status: 'running',
              phaseText: d.aiActions.phaseRunningInCwd(payload.cwd),
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'thoughtChunk') {
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              thoughts: base.thoughts + (payload.text ?? ''),
              phaseText: (payload.text ?? '').trim() || base.phaseText,
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'toolCall') {
          const title = payload.title ?? 'tool';
          const status = payload.status ?? 'running';
          const existingIdx = base.toolCalls.findIndex((t) => t.title === title);
          const nextTools =
            existingIdx >= 0
              ? base.toolCalls.map((t, i) => (i === existingIdx ? { title, status } : t))
              : [...base.toolCalls, { title, status }];
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              toolCalls: nextTools,
              phaseText: d.aiActions.phaseCallingTool(title),
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'textChunk') {
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              text: base.text + (payload.text ?? ''),
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'completed') {
          const finalText = payload.text ?? base.text;
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              status: 'completed',
              text: finalText,
              structured: payload.structured ?? extractStructuredAiResult(finalText),
              resultTopic: payload.resultTopic ?? base.resultTopic,
              resultTarget: payload.resultTarget ?? base.resultTarget,
              phaseText: d.aiActions.phaseCompleted,
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'cancelled') {
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              status: 'cancelled',
              phaseText: d.aiActions.phaseCancelled,
              updatedAt: Date.now(),
            },
          };
        }
        if (payload.kind === 'error') {
          return {
            ...prev,
            [payload.widgetId]: {
              ...base,
              status: 'error',
              error: payload.message ?? d.aiActions.phaseFailed,
              phaseText: d.aiActions.phaseFailed,
              updatedAt: Date.now(),
            },
          };
        }
        return prev;
      });

      const d = getDictionary();
      const eventBundle = bundlesRef.current.find((b) => b.package.manifest.id === payload.widgetId);
      const eventAction = (eventBundle?.package.manifest.actions ?? []).find((a) => a.id === payload.actionId);
      const toastLabel =
        eventBundle && eventAction
          ? resolveWidgetActionLabel(eventBundle.package.manifest, eventAction)
          : payload.label;
      if (payload.kind === 'completed') {
        const currentState =
          (payload.backfilledState ? toPlainRecord(payload.backfilledState) : undefined) ??
          widgetRuntimeStore.getState(payload.widgetId) ??
          toPlainRecord(eventBundle?.state?.state);
        if (eventBundle) {
          void refreshWidgetLogicAfterBackfill(
            eventBundle,
            currentState,
            payload.publishedEvent ?? null,
            true,
          );
        }
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId: payload.widgetId,
          actionId: payload.actionId,
          ok: true,
          status: 200,
          response: {
            text: payload.text ?? '',
            structured: payload.structured ?? null,
            cwd: payload.cwd,
            resultTopic: payload.resultTopic ?? null,
            resultTarget: payload.resultTarget ?? null,
          },
        });
        showToast(d.toasts.cardAiCompleted(toastLabel), 'success');
      } else if (payload.kind === 'error') {
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId: payload.widgetId,
          actionId: payload.actionId,
          ok: false,
          error: payload.message ?? 'AI action failed',
        });
        showToast(
          `${d.toasts.cardAiFailed(toastLabel)}：${payload.message ?? d.acpSession.errUnknownDetail}`,
          'error',
        );
      } else if (payload.kind === 'cancelled') {
        showToast(d.toasts.cardAiCancelled(toastLabel));
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [
    actionOutcomeSeqRef,
    bundlesRef,
    refreshWidgetLogicAfterBackfill,
    setLastActionOutcome,
    showToast,
    widgetRuntimeStore,
  ]);

  const cancelAiAction = useCallback(
    async (widgetId: string) => {
      const activeRun = runsRef.current[widgetId];
      if (!activeRun || activeRun.status !== 'running') return;

      try {
        await cancelWidgetAiAction(activeRun.runId);
      } catch {
        // Ignore already-finished run
      }

      setRunsByWidget((prev) => {
        const cur = prev[widgetId];
        if (!cur || cur.runId !== activeRun.runId) return prev;
        return {
          ...prev,
          [widgetId]: {
            ...cur,
            status: 'cancelled',
            phaseText: getDictionary().aiActions.phaseCancelled,
            updatedAt: Date.now(),
          },
        };
      });
    },
    [],
  );

  const startAiAction = useCallback(
    async (
      bundle: WidgetBundle,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => {
      const d = getDictionary();
      const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action);
      const widgetId = bundle.package.manifest.id;
      const check = validateAiActionSpec(action, bundle.package.manifest.configSchema);
      if (!check.ok) {
        showToast(`${d.toasts.cardAiValidationFailed}：${check.error}`, 'error');
        return;
      }

      const prevRun = runsRef.current[widgetId];
      if (prevRun && prevRun.status === 'running') {
        await cancelAiAction(widgetId);
      }

      const currentState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(bundle.state?.state);
      const resolveAgent =
        resolveActiveAgentSpecRef.current ?? getWidgetAgentPort()?.resolveActiveAgentSpec;
      const activeSpec = resolveAgent?.(agentsRef.current, agentPrefRef.current) ?? null;
      try {
        const resp: StartWidgetAiActionOutcome = await startWidgetAiAction({
          widgetId,
          actionId: action.id,
          confirmed,
          payload: payload ?? null,
          currentState,
          agentCommand: activeSpec?.command ?? null,
          agentArgs: activeSpec?.args ?? [],
        });
        setRunsByWidget((prev) => ({
          ...prev,
          [widgetId]: {
            runId: resp.runId,
            widgetId,
            actionId: action.id,
            label: actionLabel,
            cwd: resp.cwd,
            status: 'running',
            phaseText: d.aiActions.phaseStartingInCwd(resp.cwd),
            toolCalls: [],
            thoughts: '',
            text: '',
            structured: null,
            adopted: false,
            resultTopic: action.resultTopic ?? null,
            resultTarget: action.resultTarget ?? null,
            updatedAt: Date.now(),
          },
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setRunsByWidget((prev) => ({
          ...prev,
          [widgetId]: {
            runId: `err-${Date.now()}`,
            widgetId,
            actionId: action.id,
            label: actionLabel,
            cwd: desktopSettingsRef.current.defaultCwd ?? '.',
            status: 'error',
            phaseText: d.aiActions.phaseStartFailed,
            toolCalls: [],
            thoughts: '',
            text: '',
            structured: null,
            error: msg,
            adopted: false,
            resultTopic: action.resultTopic ?? null,
            resultTarget: action.resultTarget ?? null,
            updatedAt: Date.now(),
          },
        }));
        showToast(`${d.toasts.cardAiFailed(actionLabel)}：${msg}`, 'error');
      } finally {
        setPendingAction(null);
      }
    },
    [
      cancelAiAction,
      desktopSettingsRef,
      setPendingAction,
      showToast,
      widgetRuntimeStore,
    ],
  );

  const startAiActionRef = useRef(startAiAction);
  startAiActionRef.current = startAiAction;

  useIsomorphicLayoutEffect(() => {
    return coordinator.registerHandler('executeAiAction', (bundle, action, confirmed, payload) =>
      startAiActionRef.current(bundle, action, confirmed, payload),
    );
  }, [coordinator]);

  const copyAiResult = useCallback(
    async (widgetId: string) => {
      const run = runsRef.current[widgetId];
      if (!run || !run.text.trim()) return;
      const ok = await copyTextToClipboard(run.text);
      const t = getDictionary().toasts;
      showToast(ok ? t.cardAiCopied : t.cardAiCopyManual, ok ? 'success' : 'info');
    },
    [showToast],
  );

  const adoptAiResult = useCallback(
    async (widgetId: string) => {
      const run = runsRef.current[widgetId];
      if (!run || run.status !== 'completed') return;
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const action = (bundle?.package.manifest.actions ?? []).find((a) => a.id === run.actionId);
      if (!bundle || !action) return;

      const latestState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(bundle.state?.state);

      try {
        const outcome = await adoptWidgetAiAction({
          widgetId,
          actionId: action.id,
          cwd: run.cwd,
          text: run.text,
          structured: run.structured,
          currentState: latestState,
        });
        if (outcome.backfilledState) {
          await refreshWidgetLogicAfterBackfill(
            bundle,
            toPlainRecord(outcome.backfilledState),
            outcome.publishedEvent ?? null,
            true,
          );
        }
      } catch (err) {
        showToast(
          `${getDictionary().toasts.cardAiAdoptFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
        return;
      }

      adoptSeqRef.current += 1;
      setLastAdoptedAiAction({
        seq: adoptSeqRef.current,
        widgetId,
        actionId: action.id,
        cwd: run.cwd,
        text: run.text,
        structured: run.structured,
        resultTopic: action.resultTopic ?? null,
        resultTarget: action.resultTarget ?? null,
      });

      setRunsByWidget((prev) => {
        if (!(widgetId in prev)) return prev;
        const next = { ...prev };
        delete next[widgetId];
        return next;
      });
      showToast(getDictionary().toasts.cardAiAdopted(run.label), 'success');
    },
    [
      bundlesRef,
      refreshWidgetLogicAfterBackfill,
      showToast,
      widgetRuntimeStore,
    ],
  );

  const dismissAiResult = useCallback((widgetId: string) => {
    setRunsByWidget((prev) => {
      if (!(widgetId in prev)) return prev;
      const next = { ...prev };
      delete next[widgetId];
      return next;
    });
  }, []);

  return {
    runsByWidget,
    lastAdoptedAiAction,
    startAiAction,
    cancelAiAction,
    copyAiResult,
    adoptAiResult,
    dismissAiResult,
  };
}
