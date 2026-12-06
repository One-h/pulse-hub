import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  applyAiResultToWidgetState,
  buildAiResultTopicPayload,
  executePreviewAiPromptStream,
  extractStructuredAiResult,
  validateAiActionSpec,
} from '../canvas-runtime/aiActionRuntime';
import { resolveWidgetConfig } from '../canvas-runtime/configSchema';
import { runLogicInSandbox } from '../canvas-runtime/WorkerHost';
import type {
  ActionExecutionOutcome,
  ActionSpec,
  BusEvent,
  DesktopSettings,
  StartWidgetAiActionResp,
  WidgetAiStreamEvent,
  WidgetBundleDto,
} from '../generated/protocol';
import {
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
} from '../theme/agentConfig';
import type { ToastTone } from './useAgentSession';
import { isTauriRuntime } from './useDesktopSettings';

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
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  statesRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  setStates: React.Dispatch<React.SetStateAction<Record<string, Record<string, unknown>>>>;
  persistWidgetState: (widgetId: string, nextState: Record<string, unknown>) => void;
  dispatchEventsRef: React.MutableRefObject<
    (events: BusEvent[], targetBundles: WidgetBundleDto[], persistInTauri: boolean) => Promise<void>
  >;
  recentTopicEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  actionOutcomeSeqRef: React.MutableRefObject<number>;
  setLastActionOutcome: React.Dispatch<React.SetStateAction<ActionExecutionOutcome | null>>;
  setPendingAction: React.Dispatch<
    React.SetStateAction<{
      bundle: WidgetBundleDto;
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
  statesRef,
  configsRef,
  desktopSettingsRef,
  agents,
  agentPref,
  setStates,
  persistWidgetState,
  dispatchEventsRef,
  recentTopicEventsRef,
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

  const previewCancelsRef = useRef<Map<string, () => void>>(new Map());
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const agentPrefRef = useRef(agentPref);
  agentPrefRef.current = agentPref;

  const refreshWidgetLogicAfterBackfill = useCallback(
    async (
      bundle: WidgetBundleDto,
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
          topic: bundle.package.manifest.topics[0] ?? 'hub.ai_action',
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
      statesRef.current = { ...statesRef.current, [widgetId]: nextState };
      setStates((prev) => ({ ...prev, [widgetId]: nextState }));
      if (persistInTauri || !isTauriRuntime()) {
        persistWidgetState(widgetId, nextState);
      }
      return nextState;
    },
    [configsRef, persistWidgetState, setStates, statesRef],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void listen<WidgetAiStreamEvent>('widget-ai-event', (ev) => {
      const payload = ev.payload;
      if (!payload || typeof payload.widgetId !== 'string') return;

      setRunsByWidget((prev) => {
        const cur = prev[payload.widgetId];
        if (cur && cur.runId !== payload.runId && payload.kind !== 'started') {
          return prev;
        }
        const base: CardAiRunState = cur ?? {
          runId: payload.runId,
          widgetId: payload.widgetId,
          actionId: payload.actionId,
          label: payload.label,
          cwd: payload.cwd,
          status: 'running',
          phaseText: '正在连接默认 ACP 引擎…',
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
              cwd: payload.cwd,
              status: 'running',
              phaseText: `ACP 正在 ${payload.cwd} 中执行…`,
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
              phaseText: `调用工具：${title}`,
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
              phaseText: '执行完成',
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
              phaseText: '已取消',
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
              error: payload.message ?? 'ACP 执行失败',
              phaseText: '执行失败',
              updatedAt: Date.now(),
            },
          };
        }
        return prev;
      });

      if (payload.kind === 'completed') {
        const bundle = bundlesRef.current.find((b) => b.package.manifest.id === payload.widgetId);
        const currentState =
          payload.backfilledState ??
          statesRef.current[payload.widgetId] ??
          bundle?.state?.state ??
          {};
        if (bundle) {
          void refreshWidgetLogicAfterBackfill(
            bundle,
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
        showToast(`「${payload.label}」已完成并回填卡片`, 'success');
      } else if (payload.kind === 'error') {
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId: payload.widgetId,
          actionId: payload.actionId,
          ok: false,
          error: payload.message ?? 'AI action failed',
        });
        showToast(`「${payload.label}」失败：${payload.message ?? '未知错误'}`, 'error');
      } else if (payload.kind === 'cancelled') {
        showToast(`已取消「${payload.label}」`);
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
    statesRef,
  ]);

  const cancelAiAction = useCallback(
    async (widgetId: string) => {
      const activeRun = runsRef.current[widgetId];
      if (!activeRun || activeRun.status !== 'running') return;

      const previewCancel = previewCancelsRef.current.get(activeRun.runId);
      if (previewCancel) {
        previewCancelsRef.current.delete(activeRun.runId);
        previewCancel();
      }

      if (isTauriRuntime()) {
        try {
          await invoke<boolean>('cancel_widget_ai_action', { runId: activeRun.runId });
        } catch {
          // Ignore already-finished run
        }
      }

      setRunsByWidget((prev) => {
        const cur = prev[widgetId];
        if (!cur || cur.runId !== activeRun.runId) return prev;
        return {
          ...prev,
          [widgetId]: {
            ...cur,
            status: 'cancelled',
            phaseText: '已取消',
            updatedAt: Date.now(),
          },
        };
      });
    },
    [],
  );

  const startAiAction = useCallback(
    async (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => {
      const widgetId = bundle.package.manifest.id;
      const check = validateAiActionSpec(action, bundle.package.manifest.configSchema);
      if (!check.ok) {
        showToast(`AI 动作校验失败：${check.error}`, 'error');
        return;
      }

      const prevRun = runsRef.current[widgetId];
      if (prevRun && prevRun.status === 'running') {
        await cancelAiAction(widgetId);
      }

      const currentState = statesRef.current[widgetId] ?? bundle.state?.state ?? {};
      const currentConfig = configsRef.current[widgetId] ?? bundle.config?.config ?? {};

      if (isTauriRuntime()) {
        const activeSpec = resolveActiveAgentSpec(agentsRef.current, agentPrefRef.current);
        try {
          const resp = await invoke<StartWidgetAiActionResp>('start_widget_ai_action', {
            args: {
              widgetId,
              actionId: action.id,
              confirmed,
              payload: payload ?? null,
              currentState,
              agentCommand: activeSpec?.command ?? null,
              agentArgs: activeSpec?.args ?? [],
            },
          });
          setRunsByWidget((prev) => ({
            ...prev,
            [widgetId]: {
              runId: resp.runId,
              widgetId,
              actionId: action.id,
              label: action.label,
              cwd: resp.cwd,
              status: 'running',
              phaseText: `正在 ${resp.cwd} 启动 ACP…`,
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
              label: action.label,
              cwd: desktopSettingsRef.current.defaultCwd ?? '.',
              status: 'error',
              phaseText: '启动失败',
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
          showToast(`「${action.label}」失败：${msg}`, 'error');
        } finally {
          setPendingAction(null);
        }
        return;
      }

      // Browser Preview streaming execution
      const runId = `preview-ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      try {
        const stream = executePreviewAiPromptStream({
          package: bundle.package,
          action,
          state: currentState,
          config: currentConfig,
          globalDefaultCwd: desktopSettingsRef.current.defaultCwd,
          payload,
          callbacks: {
            onThoughtChunk: (text) => {
              setRunsByWidget((prev) => {
                const cur = prev[widgetId];
                if (!cur || cur.runId !== runId || cur.status !== 'running') return prev;
                return {
                  ...prev,
                  [widgetId]: {
                    ...cur,
                    thoughts: cur.thoughts + text,
                    phaseText: text.trim() || cur.phaseText,
                    updatedAt: Date.now(),
                  },
                };
              });
            },
            onToolCall: (title, status) => {
              setRunsByWidget((prev) => {
                const cur = prev[widgetId];
                if (!cur || cur.runId !== runId || cur.status !== 'running') return prev;
                return {
                  ...prev,
                  [widgetId]: {
                    ...cur,
                    toolCalls: [...cur.toolCalls, { title, status }],
                    phaseText: `调用工具：${title}`,
                    updatedAt: Date.now(),
                  },
                };
              });
            },
            onTextChunk: (text) => {
              setRunsByWidget((prev) => {
                const cur = prev[widgetId];
                if (!cur || cur.runId !== runId || cur.status !== 'running') return prev;
                return {
                  ...prev,
                  [widgetId]: {
                    ...cur,
                    text: cur.text + text,
                    updatedAt: Date.now(),
                  },
                };
              });
            },
          },
        });

        previewCancelsRef.current.set(runId, stream.cancel);
        setRunsByWidget((prev) => ({
          ...prev,
          [widgetId]: {
            runId,
            widgetId,
            actionId: action.id,
            label: action.label,
            cwd: stream.cwd,
            status: 'running',
            phaseText: `正在 ${stream.cwd} 连接 ACP…`,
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
        setPendingAction(null);

        const done = await stream.promise;
        previewCancelsRef.current.delete(runId);
        if (done.cancelled) {
          showToast(`已取消「${action.label}」`);
          return;
        }

        const latestState = statesRef.current[widgetId] ?? currentState;
        const backfill = applyAiResultToWidgetState({
          currentState: latestState,
          action,
          cwd: stream.cwd,
          rawText: done.text,
          structured: done.structured,
          adopted: false,
          forceWriteState: false,
        });

        let publishedEvent: BusEvent | null = null;
        if (action.resultTopic) {
          publishedEvent = {
            topic: action.resultTopic,
            payload: buildAiResultTopicPayload({
              widgetId,
              action,
              cwd: stream.cwd,
              rawText: done.text,
              structured: done.structured,
              adopted: false,
            }),
            ts: Date.now(),
            source: `action:${widgetId}:${action.id}`,
          };
          recentTopicEventsRef.current[publishedEvent.topic] = publishedEvent;
          await dispatchEventsRef.current([publishedEvent], bundlesRef.current, false);
        }

        const updatedBase = backfill.writtenToState
          ? { ...(statesRef.current[widgetId] ?? latestState), ...backfill.nextState }
          : (statesRef.current[widgetId] ?? latestState);
        if (
          backfill.writtenToState &&
          (!publishedEvent || !bundle.package.manifest.topics.includes(publishedEvent.topic))
        ) {
          await refreshWidgetLogicAfterBackfill(bundle, updatedBase, publishedEvent, false);
        } else if (backfill.writtenToState) {
          persistWidgetState(widgetId, updatedBase);
        }

        setRunsByWidget((prev) => {
          const cur = prev[widgetId];
          if (!cur || cur.runId !== runId) return prev;
          return {
            ...prev,
            [widgetId]: {
              ...cur,
              status: 'completed',
              text: done.text,
              structured: done.structured,
              phaseText: '执行完成',
              updatedAt: Date.now(),
            },
          };
        });

        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: true,
          status: 200,
          response: {
            text: done.text,
            structured: done.structured,
            cwd: stream.cwd,
            resultTopic: action.resultTopic ?? null,
            resultTarget: action.resultTarget ?? null,
            mode: 'browser-preview-acp',
          },
        });
        showToast(`「${action.label}」已完成并回填卡片`, 'success');
      } catch (err) {
        previewCancelsRef.current.delete(runId);
        const msg = err instanceof Error ? err.message : String(err);
        setRunsByWidget((prev) => ({
          ...prev,
          [widgetId]: {
            runId,
            widgetId,
            actionId: action.id,
            label: action.label,
            cwd: desktopSettingsRef.current.defaultCwd ?? '.',
            status: 'error',
            phaseText: '执行失败',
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
        showToast(`「${action.label}」失败：${msg}`, 'error');
        setPendingAction(null);
      }
    },
    [
      actionOutcomeSeqRef,
      bundlesRef,
      cancelAiAction,
      configsRef,
      desktopSettingsRef,
      dispatchEventsRef,
      persistWidgetState,
      recentTopicEventsRef,
      refreshWidgetLogicAfterBackfill,
      setLastActionOutcome,
      setPendingAction,
      showToast,
      statesRef,
    ],
  );

  const copyAiResult = useCallback(
    async (widgetId: string) => {
      const run = runsRef.current[widgetId];
      if (!run || !run.text.trim()) return;
      const ok = await copyTextToClipboard(run.text);
      showToast(ok ? '已复制 AI 结果到剪贴板' : '请手动选中文本复制', ok ? 'success' : 'info');
    },
    [showToast],
  );

  const adoptAiResult = useCallback(
    async (widgetId: string) => {
      const run = runsRef.current[widgetId];
      if (!run || run.status !== 'completed') return;
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const action = bundle?.package.manifest.actions.find((a) => a.id === run.actionId);
      if (!bundle || !action) return;

      const latestState = statesRef.current[widgetId] ?? bundle.state?.state ?? {};

      if (isTauriRuntime()) {
        try {
          const outcome = await invoke<{
            backfilledState?: Record<string, unknown> | null;
            publishedEvent?: BusEvent | null;
          }>('adopt_widget_ai_action', {
            args: {
              widgetId,
              actionId: action.id,
              cwd: run.cwd,
              text: run.text,
              structured: run.structured,
              currentState: latestState,
            },
          });
          if (outcome.backfilledState) {
            await refreshWidgetLogicAfterBackfill(
              bundle,
              outcome.backfilledState,
              outcome.publishedEvent ?? null,
              true,
            );
          }
        } catch (err) {
          showToast(`采纳失败：${err instanceof Error ? err.message : String(err)}`, 'error');
          return;
        }
      } else {
        const backfill = applyAiResultToWidgetState({
          currentState: latestState,
          action,
          cwd: run.cwd,
          rawText: run.text,
          structured: run.structured,
          adopted: true,
          forceWriteState: true,
        });
        let publishedEvent: BusEvent | null = null;
        if (action.resultTopic) {
          publishedEvent = {
            topic: action.resultTopic,
            payload: buildAiResultTopicPayload({
              widgetId,
              action,
              cwd: run.cwd,
              rawText: run.text,
              structured: run.structured,
              adopted: true,
            }),
            ts: Date.now(),
            source: `action:${widgetId}:${action.id}`,
          };
          recentTopicEventsRef.current[publishedEvent.topic] = publishedEvent;
          await dispatchEventsRef.current([publishedEvent], bundlesRef.current, false);
        }
        await refreshWidgetLogicAfterBackfill(bundle, backfill.nextState, publishedEvent, false);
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
      showToast(`已采纳「${run.label}」并回填至卡片`, 'success');
    },
    [
      bundlesRef,
      dispatchEventsRef,
      recentTopicEventsRef,
      refreshWidgetLogicAfterBackfill,
      showToast,
      statesRef,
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
