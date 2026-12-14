import { useCallback, useMemo, useRef, useState } from 'react';
import {
  executeWidgetAction as executeWidgetActionApi,
  getRecentTopicEvents,
  listSecretKeys,
  saveWidgetConfig,
  setSecret,
  setWidgetAiReadable,
} from '@platform/api/widgets';
import { actionRequiresConfirm, resolveActionKind } from '../ai-actions/aiActionRuntime';
import { runLogicInSandbox } from '../sandbox/WorkerHost';
import type { PendingActionConfirm } from './ActionConfirmModal';
import type { ActionSpec, BusEvent, WidgetBundle } from '@contracts';
import type { ActionExecutionOutcome, ActionExecutionResult } from '../ai-actions/aiActionRuntime';
import { toPlainRecord } from '@shared/lib/plainRecord';
import {
  getCurrentLocale,
  getDictionary,
  resolveWidgetActionLabel,
  resolveWidgetName,
} from '@shared/i18n';
import type { WidgetRuntimeStore } from '../model/widgetRuntimeStore';
import type { ShowToastFn } from '@shared/hooks/useToast';
import type { PersistWidgetStateFn } from '../hooks/useWidgetStore';
import { buildConfigReevalEvent, formatActionResponseSummary } from '../model/widgetHelpers';

export interface WidgetActionsCoordinatorPort {
  getLastWidgetEvent(widgetId: string): BusEvent | undefined;
  setLastWidgetEvent(widgetId: string, event: BusEvent): void;
  setRecentTopicEvent(topic: string, event: BusEvent): void;
  dispatchEventsToWidgets(
    events: BusEvent[],
    targetBundles: WidgetBundle[],
    persistInTauri: boolean,
  ): Promise<void>;
  executeAiAction(
    bundle: WidgetBundle,
    action: ActionSpec,
    confirmed: boolean,
    payload?: Record<string, unknown>,
  ): Promise<boolean>;
}

export interface UseWidgetActionsParams {
  bundles: WidgetBundle[];
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<string, Record<string, unknown>>>>;
  applyBundles: (
    nextOrUpdater: WidgetBundle[] | ((prev: WidgetBundle[]) => WidgetBundle[]),
  ) => WidgetBundle[];
  persistWidgetState: PersistWidgetStateFn;
  coordinator: WidgetActionsCoordinatorPort;
  showToast: ShowToastFn;
}

export function useWidgetActions({
  bundles,
  bundlesRef,
  widgetRuntimeStore,
  configsRef,
  setConfigs,
  applyBundles,
  persistWidgetState,
  coordinator,
  showToast,
}: UseWidgetActionsParams) {
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const secretKeySet = useMemo(() => new Set(secretKeys), [secretKeys]);
  const secretKeySetRef = useRef<Set<string>>(secretKeySet);
  secretKeySetRef.current = secretKeySet;

  const [configTargetId, setConfigTargetId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingActionConfirm | null>(null);
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);
  const [lastActionOutcome, setLastActionOutcome] = useState<ActionExecutionOutcome | null>(null);
  const actionOutcomeSeqRef = useRef(0);

  const refreshSecretKeys = useCallback(async () => {
    try {
      const list = await listSecretKeys();
      setSecretKeys(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const handleCreateSecret = useCallback(
    async (key: string, plaintext: string) => {
      const cleanKey = key.trim();
      if (!cleanKey || !plaintext.trim()) {
        throw new Error(getDictionary().toasts.secretNameValueRequired);
      }
      await setSecret({ key: cleanKey, value: plaintext });
      await refreshSecretKeys();
      showToast(getDictionary().toasts.secretSaved(cleanKey), 'success');
    },
    [refreshSecretKeys, showToast],
  );

  const handleSaveWidgetConfig = useCallback(
    async (widgetId: string, nextConfig: Record<string, unknown>) => {
      setSavingConfig(true);
      try {
        const saved = await saveWidgetConfig({
          widgetId,
          config: nextConfig,
        });
        const updatedAt = saved.updatedAt;

        setConfigs((prev) => {
          const next = { ...prev, [widgetId]: nextConfig };
          configsRef.current = next;
          return next;
        });
        applyBundles((prev) =>
          prev.map((b) =>
            b.package.manifest.id === widgetId
              ? { ...b, config: { widgetId, config: nextConfig, updatedAt } }
              : b,
          ),
        );

        const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
        if (bundle?.package.logicJs) {
          const currentState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(bundle.state?.state);
          const prevEvent = coordinator.getLastWidgetEvent(widgetId);
          let fallbackEvent: BusEvent | undefined;
          if (!prevEvent && (bundle.package.manifest.topics?.length ?? 0) > 0) {
            try {
              const recent = await getRecentTopicEvents(bundle.package.manifest.topics ?? []);
              fallbackEvent = recent[0];
            } catch {
              // Ignore replay unavailability
            }
          }
          const eventToRun = buildConfigReevalEvent(
            bundle,
            currentState,
            prevEvent,
            fallbackEvent,
          );

          if (fallbackEvent && !prevEvent) {
            coordinator.setLastWidgetEvent(widgetId, fallbackEvent);
          }

          const nextState = await runLogicInSandbox(
            bundle.package.logicJs,
            eventToRun,
            currentState,
            nextConfig,
            { locale: getCurrentLocale() },
          );
          widgetRuntimeStore.setState(widgetId, nextState);
          persistWidgetState(widgetId, nextState, { immediate: true });
        }

        setConfigTargetId(null);
        const widgetTitle = bundle ? resolveWidgetName(bundle.package.manifest) : widgetId;
        showToast(getDictionary().toasts.savedWidgetConfig(widgetTitle), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.saveConfigFailed, 'error', { details: err });
      } finally {
        setSavingConfig(false);
      }
    },
    [
      applyBundles,
      bundlesRef,
      configsRef,
      coordinator,
      persistWidgetState,
      setConfigs,
      showToast,
      widgetRuntimeStore,
    ],
  );

  const handleToggleWidgetAiRead = useCallback(
    async (widgetId: string, allowAiRead: boolean) => {
      try {
        const resolved = await setWidgetAiReadable({
          widgetId,
          allowAiRead,
        });
        applyBundles((prev) =>
          prev.map((item) =>
            item.package.manifest.id === widgetId
              ? { ...item, allowAiRead: resolved }
              : item,
          ),
        );
        const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
        const name = targetBundle
          ? resolveWidgetName(targetBundle.package.manifest)
          : widgetId;
        const toasts = getDictionary().toasts;
        showToast(
          resolved ? toasts.aiReadAllowed(name) : toasts.aiReadBlocked(name),
          'success',
        );
      } catch (err) {
        showToast(
          `${getDictionary().toasts.aiReadUpdateFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [applyBundles, bundlesRef, showToast],
  );

  const executeWidgetAction = useCallback(
    async (
      bundle: WidgetBundle,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => {
      const kind = resolveActionKind(action);
      if (kind === 'ai_prompt') {
        const executed = await coordinator.executeAiAction(bundle, action, confirmed, payload);
        if (!executed) {
          showToast(getDictionary().toasts.aiRunnerNotReady, 'error');
        }
        return;
      }

      const widgetId = bundle.package.manifest.id;
      const actionKey = `${widgetId}:${action.id}`;
      setRunningActionKey(actionKey);
      try {
        const result: ActionExecutionResult = await executeWidgetActionApi({
          widgetId,
          actionId: action.id,
          confirmed,
          payload: payload ?? null,
        });

        const summary = formatActionResponseSummary(result.response);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: true,
          status: result.status,
          response: result.response,
        });
        const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action);
        if (kind === 'bus_publish') {
          showToast(getDictionary().toasts.publishedToBus(actionLabel), 'success');
        } else {
          showToast(getDictionary().toasts.actionSucceeded(actionLabel, summary), 'success');
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: false,
          error: errMsg,
        });
        showToast(getDictionary().toasts.actionFailed(actionLabel), 'error', { details: errMsg });
      } finally {
        setRunningActionKey((cur) => (cur === actionKey ? null : cur));
        setPendingAction(null);
      }
    },
    [bundlesRef, coordinator, showToast],
  );

  const handleTriggerAction = useCallback(
    (bundle: WidgetBundle, action: ActionSpec, payload?: Record<string, unknown>) => {
      if (actionRequiresConfirm(action)) {
        setPendingAction({ bundle, action, payload });
        return;
      }
      void executeWidgetAction(bundle, action, false, payload);
    },
    [executeWidgetAction],
  );

  const handleTriggerActionById = useCallback(
    (
      widgetId: string,
      actionId: string,
      payload?: Record<string, unknown>,
    ): { ok: boolean; error?: string } => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!bundle) {
        return { ok: false, error: `widget '${widgetId}' not found` };
      }
      const action = (bundle.package.manifest.actions ?? []).find((a) => a.id === actionId);
      if (!action) {
        return { ok: false, error: `action '${actionId}' is not declared in manifest.actions` };
      }
      handleTriggerAction(bundle, action, payload);
      return { ok: true };
    },
    [bundlesRef, handleTriggerAction],
  );

  const handleSandboxStateUpdate = useCallback(
    (widgetId: string, incomingState: Record<string, unknown>, merge: boolean) => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const prev = widgetRuntimeStore.getState(widgetId) ?? bundle?.state?.state ?? {};
      const nextState = merge ? { ...prev, ...incomingState } : incomingState;
      widgetRuntimeStore.setState(widgetId, nextState);
      persistWidgetState(widgetId, nextState, { immediate: true });
    },
    [bundlesRef, persistWidgetState, widgetRuntimeStore],
  );

  const configBundle =
    configTargetId !== null
      ? bundles.find((b) => b.package.manifest.id === configTargetId) ?? null
      : null;

  return {
    secretKeys,
    secretKeySet,
    secretKeySetRef,
    configTargetId,
    setConfigTargetId,
    configBundle,
    savingConfig,
    pendingAction,
    setPendingAction,
    runningActionKey,
    lastActionOutcome,
    setLastActionOutcome,
    actionOutcomeSeqRef,
    refreshSecretKeys,
    handleCreateSecret,
    handleSaveWidgetConfig,
    handleToggleWidgetAiRead,
    executeWidgetAction,
    handleTriggerAction,
    handleTriggerActionById,
    handleSandboxStateUpdate,
  };
}
