import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  executePreviewAction,
  loadPreviewBundles,
  savePreviewConfig,
  savePreviewLayout,
  savePreviewState,
} from './canvas-runtime/browserPreview';
import { resolveWidgetConfig } from './canvas-runtime/configSchema';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import { AcpDrawer } from './components/AcpDrawer';
import {
  ActionConfirmModal,
  type PendingActionConfirm,
} from './components/ActionConfirmModal';
import { HybridCanvas, type PulseSignal } from './components/HybridCanvas';
import { SettingsModal } from './components/SettingsModal';
import { WidgetConfigModal } from './components/WidgetConfigModal';
import type {
  ActionExecutionResult,
  ActionSpec,
  BusEvent,
  CanvasLayoutItem,
  RuntimeInfo,
  WidgetBundleDto,
} from './generated/protocol';
import {
  loadAgentPreference,
  saveAgentPreference,
  type AgentPreference,
  type DetectedAcpAgent,
} from './theme/agentConfig';
import {
  applyThemeTokensToDom,
  loadSavedThemeId,
  saveThemeId,
  THEMES,
  type ThemeId,
} from './theme/tokens';

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function formatActionResponseSummary(response: unknown): string {
  if (response == null || response === '') return '';
  if (typeof response === 'string') {
    const trimmed = response.trim();
    return trimmed ? ` · ${trimmed.slice(0, 60)}` : '';
  }
  if (typeof response === 'object' && !Array.isArray(response)) {
    const rec = response as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return ` · ${rec.message.trim().slice(0, 60)}`;
    }
    if (typeof rec.status === 'string' && rec.status.trim()) {
      return ` · ${rec.status.trim()}`;
    }
  }
  return '';
}

export const App: React.FC = () => {
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedThemeId());
  const activeTheme = THEMES[themeId];

  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const [configs, setConfigs] = useState<Record<string, Record<string, unknown>>>({});
  const [windowHidden, setWindowHidden] = useState(false);
  const [lowPower, setLowPower] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);

  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [agentPref, setAgentPref] = useState<AgentPreference>(() => loadAgentPreference());

  const [acpOpen, setAcpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [configTargetId, setConfigTargetId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingActionConfirm | null>(null);
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);

  const bundlesRef = useRef<WidgetBundleDto[]>([]);
  bundlesRef.current = bundles;
  const statesRef = useRef<Record<string, Record<string, unknown>>>({});
  statesRef.current = states;
  const configsRef = useRef<Record<string, Record<string, unknown>>>({});
  configsRef.current = configs;
  const lastEventsRef = useRef<Record<string, BusEvent>>({});

  useEffect(() => {
    applyThemeTokensToDom(activeTheme);
    saveThemeId(themeId);
  }, [activeTheme, themeId]);

  const handleUpdateAgentPref = (next: AgentPreference) => {
    setAgentPref(next);
    saveAgentPreference(next);
  };

  const showToast = (message: string, tone: ToastState['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToast({ id, message, tone });
    window.setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 3600);
  };

  const persistWidgetState = (widgetId: string, nextState: Record<string, unknown>) => {
    if (isTauriRuntime()) {
      void invoke('save_widget_state', { widgetId, state: nextState }).catch(() => {});
    } else {
      savePreviewState(widgetId, nextState);
    }
  };

  const loadWidgets = async () => {
    if (!isTauriRuntime()) {
      const previewList = loadPreviewBundles();
      const nextStates: Record<string, Record<string, unknown>> = {};
      const nextConfigs: Record<string, Record<string, unknown>> = {};
      for (const b of previewList) {
        const id = b.package.manifest.id;
        if (b.state?.state) {
          nextStates[id] = b.state.state;
        }
        nextConfigs[id] = resolveWidgetConfig(
          b.package.manifest.configSchema,
          b.config?.config ?? null,
        );
      }
      setBundles(previewList);
      setConfigs(nextConfigs);
      configsRef.current = nextConfigs;
      setStates((prev) => ({ ...nextStates, ...prev }));

      const seeds = buildPreviewSeedEvents();
      const seedInitialStates = buildPreviewSeedInitialStates();
      for (const b of previewList) {
        const id = b.package.manifest.id;
        const seedEvent = seeds[id];
        if (!seedEvent) continue;
        if (!lastEventsRef.current[id]) {
          lastEventsRef.current[id] = seedEvent;
        }
        if (!b.state?.state && b.package.logicJs) {
          const resolvedCfg = nextConfigs[id] ?? {};
          const initialState = seedInitialStates[id] ?? {};
          void runLogicInSandbox(b.package.logicJs, seedEvent, initialState, resolvedCfg)
            .then((nextState) => {
              setStates((prev) => ({ ...prev, [id]: nextState }));
              savePreviewState(id, nextState);
            })
            .catch(() => {});
        }
      }
      return;
    }

    try {
      const list = await invoke<WidgetBundleDto[]>('list_widgets_with_state');
      setBundles(list);
      const nextStates: Record<string, Record<string, unknown>> = {};
      const nextConfigs: Record<string, Record<string, unknown>> = {};
      for (const b of list) {
        const id = b.package.manifest.id;
        if (b.state?.state) {
          nextStates[id] = b.state.state;
        }
        nextConfigs[id] = resolveWidgetConfig(
          b.package.manifest.configSchema,
          b.config?.config ?? null,
        );
      }
      setConfigs(nextConfigs);
      configsRef.current = nextConfigs;
      setStates((prev) => ({ ...nextStates, ...prev }));
    } catch (err) {
      showToast(`加载卡片失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAcpOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      const hidden = document.hidden;
      setWindowHidden(hidden);
      if (isTauriRuntime()) {
        void invoke('set_window_hidden', { hidden }).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) {
      void loadWidgets();
      return;
    }
    let ws: WebSocket | null = null;
    let unlistenFocus: (() => void) | null = null;
    let disposed = false;

    const bootstrap = async () => {
      try {
        const info = await invoke<RuntimeInfo>('get_runtime_info');
        setRuntime(info);
        await loadWidgets();

        const detected = await invoke<DetectedAcpAgent[]>('acp_detect_agents');
        setAgents(detected);
        if (!loadAgentPreference().selectedId) {
          const first = detected.find((a) => a.installed);
          if (first) {
            handleUpdateAgentPref({ ...loadAgentPreference(), selectedId: first.id });
          }
        }

        ws = new WebSocket(info.wsUrl);
        ws.onmessage = async (msg) => {
          const event = JSON.parse(String(msg.data)) as BusEvent;
          if (
            event.topic === 'hub.widget.updated' ||
            event.topic === 'hub.widget.deleted' ||
            event.topic === 'hub.layout.updated'
          ) {
            await loadWidgets();
            return;
          }

          for (const b of bundlesRef.current) {
            const id = b.package.manifest.id;
            if (!b.package.manifest.topics.includes(event.topic)) continue;
            lastEventsRef.current[id] = event;

            setPulseSignal({
              id: Date.now() + Math.random(),
              widgetId: id,
              color: THEMES[loadSavedThemeId()].colors.accent,
            });

            const logicCode = b.package.logicJs;
            if (!logicCode) continue;

            const prevState = statesRef.current[id] ?? b.state?.state ?? {};
            const resolvedConfig = resolveWidgetConfig(
              b.package.manifest.configSchema,
              configsRef.current[id],
            );

            void runLogicInSandbox(logicCode, event, prevState, resolvedConfig)
              .then((nextState) => {
                setStates((s) => ({ ...s, [id]: nextState }));
                persistWidgetState(id, nextState);
              })
              .catch(() => {
                // Isolated logic failure does not affect other widgets
              });
          }
        };

        const unlisten = await listen<boolean>('window-focus-changed', (ev) => {
          setLowPower(!ev.payload);
        });
        if (disposed) {
          unlisten();
        } else {
          unlistenFocus = unlisten;
        }
      } catch (err) {
        showToast(`底座初始化失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    };

    void bootstrap();
    return () => {
      disposed = true;
      ws?.close();
      unlistenFocus?.();
    };
  }, []);

  const handleLayoutChange = (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
    setBundles((prev) =>
      prev.map((b) =>
        b.package.manifest.id === item.widgetId ? { ...b, layout: item } : b,
      ),
    );
    if (options?.persist === false) return;
    if (isTauriRuntime()) {
      void invoke('save_layout', { item }).catch(() => {});
    } else {
      savePreviewLayout(item);
    }
  };

  const handleSaveWidgetConfig = async (
    widgetId: string,
    nextConfig: Record<string, unknown>,
  ) => {
    setSavingConfig(true);
    try {
      let updatedAt = Date.now();
      if (isTauriRuntime()) {
        const saved = await invoke<{ updatedAt: number }>('save_widget_config', {
          widgetId,
          config: nextConfig,
        });
        updatedAt = saved.updatedAt;
      } else {
        savePreviewConfig(widgetId, nextConfig);
      }

      setConfigs((prev) => {
        const next = { ...prev, [widgetId]: nextConfig };
        configsRef.current = next;
        return next;
      });
      setBundles((prev) =>
        prev.map((b) =>
          b.package.manifest.id === widgetId
            ? { ...b, config: { widgetId, config: nextConfig, updatedAt } }
            : b,
        ),
      );

      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (bundle?.package.logicJs) {
        const currentState = statesRef.current[widgetId] ?? bundle.state?.state ?? {};
        const prevEvent = lastEventsRef.current[widgetId];
        const eventToRun: BusEvent = prevEvent
          ? { ...prevEvent, ts: Date.now(), source: 'ui:config' }
          : {
              topic: bundle.package.manifest.topics[0] ?? 'hub.config.updated',
              payload: currentState,
              ts: Date.now(),
              source: 'ui:config',
            };

        const nextState = await runLogicInSandbox(
          bundle.package.logicJs,
          eventToRun,
          currentState,
          nextConfig,
        );
        setStates((prev) => ({ ...prev, [widgetId]: nextState }));
        persistWidgetState(widgetId, nextState);
      }

      setConfigTargetId(null);
      showToast(`已保存「${bundle?.package.manifest.name ?? widgetId}」配置并立即生效`, 'success');
    } catch (err) {
      showToast(`保存配置失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const executeWidgetAction = async (
    bundle: WidgetBundleDto,
    action: ActionSpec,
    confirmed: boolean,
  ) => {
    const widgetId = bundle.package.manifest.id;
    const actionKey = `${widgetId}:${action.id}`;
    setRunningActionKey(actionKey);
    try {
      const result: ActionExecutionResult = isTauriRuntime()
        ? await invoke<ActionExecutionResult>('execute_widget_action', {
            widgetId,
            actionId: action.id,
            confirmed,
          })
        : await executePreviewAction(bundle, action.id, confirmed);

      const summary = formatActionResponseSummary(result.response);
      showToast(`操作「${result.label}」执行成功（HTTP ${result.status}）${summary}`, 'success');
    } catch (err) {
      showToast(
        `操作「${action.label}」失败：${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      setRunningActionKey((cur) => (cur === actionKey ? null : cur));
      setPendingAction(null);
    }
  };

  const handleTriggerAction = (bundle: WidgetBundleDto, action: ActionSpec) => {
    if (action.requiresConfirm !== false) {
      setPendingAction({ bundle, action });
      return;
    }
    void executeWidgetAction(bundle, action, false);
  };

  const handleExportWidget = async (widgetId: string) => {
    if (!isTauriRuntime()) {
      showToast('浏览器预览模式不支持导出本地 .pulsewidget 文件');
      return;
    }
    try {
      const exportedPath = await invoke<string>('export_widget_package', { widgetId });
      showToast(`已导出分享包：${exportedPath}`, 'success');
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDeleteWidget = async (widgetId: string) => {
    const ok = window.confirm(`确认删除卡片 "${widgetId}" 及其本地状态？`);
    if (!ok) return;
    if (!isTauriRuntime()) {
      setBundles((prev) => prev.filter((b) => b.package.manifest.id !== widgetId));
      showToast(`已在预览视图移除卡片 ${widgetId}`);
      return;
    }
    try {
      await invoke('delete_widget', { widgetId, confirmed: true });
      await loadWidgets();
      showToast(`已删除卡片 ${widgetId}`);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDisconnectAgent = async () => {
    if (!runtime) return;
    await invoke('acp_disconnect');
    showToast('已回收外部 Agent 子进程（0 MB）');
  };

  const simulatePush = async () => {
    if (!runtime) return;
    const val = Math.floor(20 + Math.random() * 75);
    await fetch(`${runtime.baseUrl}/api/v1/push/system.pulse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtime.token}`,
      },
      body: JSON.stringify({ value: val, status: val >= 80 ? 'error' : 'ok' }),
    });
    await fetch(`${runtime.baseUrl}/api/v1/push/system.metrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtime.token}`,
      },
      body: JSON.stringify({
        service: 'Pulse Core',
        status: val >= 80 ? 'degraded' : 'healthy',
        latencyMs: Math.floor(4 + Math.random() * 25),
      }),
    });
    showToast('已发送测试 Push 事件');
  };

  const configBundle =
    configTargetId !== null
      ? bundles.find((b) => b.package.manifest.id === configTargetId) ?? null
      : null;

  return (
    <div className="app-shell">
      <header className="hud-dock hud-dock-minimal">
        <div className="hud-left">
          <span className="hud-brand-mark" />
          <span className="hud-brand">Pulse Hub</span>
        </div>

        <nav className="hud-actions">
          <button
            type="button"
            className={`dock-btn dock-btn-primary ${acpOpen ? 'active' : ''}`}
            onClick={() => setAcpOpen((prev) => !prev)}
            title="呼出 Agent (⌘K)"
          >
            Agent <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={() => setSettingsOpen(true)}
            title="设置 (⌘,)"
          >
            ⚙ 设置
          </button>
        </nav>
      </header>

      {toast && (
        <div className={`hud-toast hud-toast-${toast.tone}`} role="status">
          {toast.message}
        </div>
      )}

      <HybridCanvas
        bundles={bundles}
        states={states}
        tokens={activeTheme}
        windowHidden={windowHidden}
        lowPower={lowPower}
        pulseSignal={pulseSignal}
        runningActionKey={runningActionKey}
        onLayoutChange={handleLayoutChange}
        onOpenConfig={(bundle) => setConfigTargetId(bundle.package.manifest.id)}
        onTriggerAction={handleTriggerAction}
        onExportWidget={(id) => void handleExportWidget(id)}
        onDeleteWidget={(id) => void handleDeleteWidget(id)}
      />

      <WidgetConfigModal
        bundle={configBundle}
        currentConfig={configBundle ? configs[configBundle.package.manifest.id] ?? {} : {}}
        saving={savingConfig}
        onSave={handleSaveWidgetConfig}
        onClose={() => setConfigTargetId(null)}
      />

      <ActionConfirmModal
        pending={pendingAction}
        busy={
          pendingAction !== null &&
          runningActionKey === `${pendingAction.bundle.package.manifest.id}:${pendingAction.action.id}`
        }
        onConfirm={(pending) => executeWidgetAction(pending.bundle, pending.action, true)}
        onCancel={() => setPendingAction(null)}
      />

      <AcpDrawer
        open={acpOpen}
        runtime={runtime}
        agents={agents}
        agentPref={agentPref}
        onChangeAgentPref={handleUpdateAgentPref}
        onOpenSettings={() => setSettingsOpen(true)}
        onClose={() => setAcpOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        runtime={runtime}
        activeTheme={activeTheme}
        agents={agents}
        agentPref={agentPref}
        onSelectTheme={setThemeId}
        onChangeAgentPref={handleUpdateAgentPref}
        onDisconnectAgent={() => void handleDisconnectAgent()}
        onWidgetInstalled={() => void loadWidgets()}
        onSimulatePush={() => void simulatePush()}
        onNotify={(msg) => showToast(msg)}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
};
