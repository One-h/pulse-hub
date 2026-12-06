import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { computeAutoLayout, type AutoLayoutStrategy } from './canvas-runtime/AutoLayout';
import { verifyWidgetInSandbox } from './canvas-runtime/SandboxVerifier';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import { AcpDrawer } from './components/AcpDrawer';
import { HybridCanvas, type PulseSignal } from './components/HybridCanvas';
import { SettingsModal } from './components/SettingsModal';
import type {
  BusEvent,
  CanvasLayoutItem,
  RuntimeInfo,
  SandboxVerifyRequest,
  WidgetBundleDto,
} from './generated/protocol';
import {
  loadAgentPreference,
  saveAgentPreference,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from './theme/agentConfig';
import {
  applyThemeTokensToDom,
  loadSavedThemeId,
  saveThemeId,
  THEMES,
  type ThemeId,
} from './theme/tokens';

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const App: React.FC = () => {
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedThemeId());
  const activeTheme = THEMES[themeId];
  const activeThemeRef = useRef(activeTheme);
  activeThemeRef.current = activeTheme;

  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const [windowHidden, setWindowHidden] = useState(false);
  const [lowPower, setLowPower] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);

  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [agentPref, setAgentPref] = useState<AgentPreference>(() => loadAgentPreference());

  const [acpOpen, setAcpOpen] = useState(false);
  const [targetWidget, setTargetWidget] = useState<TargetWidgetContext | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const toggleAcpDrawer = () => {
    setAcpOpen((prev) => {
      if (prev) {
        setTargetWidget(null);
      }
      return !prev;
    });
  };

  const handleRemixWidget = (target: TargetWidgetContext) => {
    setTargetWidget(target);
    setAcpOpen(true);
  };

  useEffect(() => {
    applyThemeTokensToDom(activeTheme);
    saveThemeId(themeId);
  }, [activeTheme, themeId]);

  const handleUpdateAgentPref = (next: AgentPreference) => {
    setAgentPref(next);
    saveAgentPreference(next);
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const loadWidgets = async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await invoke<WidgetBundleDto[]>('list_widgets_with_state');
      setBundles(list);
      const nextStates: Record<string, Record<string, unknown>> = {};
      for (const b of list) {
        if (b.state?.state) {
          nextStates[b.package.manifest.id] = b.state.state;
        }
      }
      setStates((prev) => ({ ...nextStates, ...prev }));
    } catch (err) {
      showToast(`加载卡片失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleAcpDrawer();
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
      const demo: WidgetBundleDto[] = [
        {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id: 'com.pulsehub.pulse-radar',
              name: 'CPU Pulse Radar',
              version: '0.1.0',
              author: 'pulse-hub',
              renderer: 'canvas-worker',
              defaultSize: { w: 340, h: 200 },
              topics: ['system.pulse'],
              sources: [],
              permissions: { network: [] },
              configSchema: {},
              actions: [],
            },
            logicJs:
              'export function onEvent(event, state) { const history = Array.isArray(state.history) ? state.history.slice(-16) : []; const v = typeof event.payload?.value === "number" ? event.payload.value : 0; history.push(v); return { title: "LOCAL CPU · NATIVE", value: v, history }; }',
            viewJs: `
export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const c = tokens?.colors || {};
  const pad = 14;
  const bg = c.surface || '#13151a';
  const accent = c.accent || '#7c8cf8';
  const value = typeof state?.value === 'number' ? state.value : 42.6;
  const history = Array.isArray(state?.history) ? state.history : [18, 26, 23, 35, 41, 38, 52, 46, 42.6];
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = c.border || 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 2; i++) {
    const gy = height - pad - ((height - 84) * i) / 3;
    ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(width - pad, gy); ctx.stroke();
  }
  const plotLeft = pad, plotRight = width - pad, plotBottom = height - pad - 4, plotHeight = Math.max(40, height - 88);
  const pts = history.map((v, i) => ({
    x: plotLeft + (i / Math.max(1, history.length - 1)) * (plotRight - plotLeft),
    y: plotBottom - (Math.min(100, Math.max(0, v)) / 100) * plotHeight,
  }));
  if (pts.length > 1) {
    ctx.beginPath(); ctx.moveTo(pts[0].x, plotBottom); pts.forEach((p) => ctx.lineTo(p.x, p.y)); ctx.lineTo(pts[pts.length - 1].x, plotBottom); ctx.closePath();
    ctx.fillStyle = accent; ctx.globalAlpha = 0.16; ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y))); ctx.stroke();
  }
  ctx.fillStyle = c.textSecondary || '#9ca3af'; ctx.font = '500 11px ui-monospace, monospace';
  ctx.fillText(String(state?.title || 'LOCAL CPU · NATIVE'), pad, pad + 11);
  ctx.fillStyle = c.textPrimary || '#f3f4f6'; ctx.font = '700 26px system-ui, sans-serif';
  ctx.fillText(value.toFixed(1) + '%', pad, pad + 42);
  return false;
}`,
          },
          state: {
            widgetId: 'com.pulsehub.pulse-radar',
            state: {
              title: 'LOCAL CPU · NATIVE',
              value: 42.6,
              status: 'ok',
              history: [18, 26, 23, 35, 41, 38, 52, 46, 42.6],
            },
            updatedAt: Date.now(),
          },
          layout: { widgetId: 'com.pulsehub.pulse-radar', x: 100, y: 120, w: 340, h: 200, visible: true, zIndex: 1 },
        },
        {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id: 'com.pulsehub.preview-mem',
              name: 'Memory',
              version: '0.1.0',
              author: 'pulse-hub',
              renderer: 'schema',
              defaultSize: { w: 280, h: 150 },
              topics: [],
              sources: [],
              permissions: { network: [] },
              configSchema: {},
              actions: [],
            },
            viewJs: 'export function render() { return false; }',
          },
          state: {
            widgetId: 'com.pulsehub.preview-mem',
            state: {
              title: 'Host Memory',
              badge: 'ok',
              metrics: [
                { label: 'Used', value: '18.4 / 36 GB' },
                { label: 'Pressure', value: '51%' },
              ],
            },
            updatedAt: Date.now(),
          },
          layout: { widgetId: 'com.pulsehub.preview-mem', x: 460, y: 160, w: 280, h: 150, visible: true, zIndex: 2 },
        },
        {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id: 'com.pulsehub.preview-ci',
              name: 'CI Pipeline',
              version: '0.1.0',
              author: 'pulse-hub',
              renderer: 'schema',
              defaultSize: { w: 300, h: 160 },
              topics: [],
              sources: [],
              permissions: { network: [] },
              configSchema: {},
              actions: [],
            },
            viewJs: 'export function render() { return false; }',
          },
          state: {
            widgetId: 'com.pulsehub.preview-ci',
            state: {
              title: 'GitHub Actions',
              badge: 'passing',
              metrics: [
                { label: 'Branch', value: 'main' },
                { label: 'Checks', value: '19 / 19' },
              ],
            },
            updatedAt: Date.now(),
          },
          layout: { widgetId: 'com.pulsehub.preview-ci', x: 240, y: 340, w: 300, h: 160, visible: true, zIndex: 3 },
        },
      ];
      setBundles(demo);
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
          const parsed = JSON.parse(String(msg.data)) as
            | BusEvent
            | ({ type: 'widget.verify.request' } & SandboxVerifyRequest);
          if ('type' in parsed && parsed.type === 'widget.verify.request') {
            const verifyResult = await verifyWidgetInSandbox(parsed, activeThemeRef.current);
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'widget.verify.result',
                  requestId: parsed.requestId,
                  result: verifyResult,
                }),
              );
            }
            return;
          }

          const event = parsed as BusEvent;
          if (
            event.topic === 'hub.widget.updated' ||
            event.topic === 'hub.widget.deleted' ||
            event.topic === 'hub.layout.updated'
          ) {
            await loadWidgets();
            return;
          }

          setBundles((currentBundles) => {
            for (const b of currentBundles) {
              const id = b.package.manifest.id;
              if (!b.package.manifest.topics.includes(event.topic)) continue;
              const logicCode = b.package.logicJs;

              setPulseSignal({
                id: Date.now() + Math.random(),
                widgetId: id,
                color: THEMES[loadSavedThemeId()].colors.accent,
              });

              if (!logicCode) continue;

              setStates((prev) => {
                const prevState = prev[id] ?? {};
                void runLogicInSandbox(logicCode, event, prevState)
                  .then((nextState) => {
                    setStates((s) => ({ ...s, [id]: nextState }));
                    void invoke('save_widget_state', { widgetId: id, state: nextState });
                  })
                  .catch(() => {
                    // Isolated logic failure does not affect other widgets
                  });
                return prev;
              });
            }
            return currentBundles;
          });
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
        showToast(`底座初始化失败：${err instanceof Error ? err.message : String(err)}`);
      }
    };

    void bootstrap();
    return () => {
      disposed = true;
      ws?.close();
      unlistenFocus?.();
    };
  }, []);

  const handleLayoutChange = (item: CanvasLayoutItem) => {
    setBundles((prev) =>
      prev.map((b) =>
        b.package.manifest.id === item.widgetId ? { ...b, layout: item } : b,
      ),
    );
    if (isTauriRuntime()) {
      void invoke('save_layout', { item }).catch(() => {});
    }
  };

  const handleAutoLayout = async (strategy: AutoLayoutStrategy) => {
    if (isTauriRuntime()) {
      try {
        const items = await invoke<CanvasLayoutItem[]>('auto_layout_canvas', { strategy });
        setBundles((prev) =>
          prev.map((b) => {
            const match = items.find((i) => i.widgetId === b.package.manifest.id);
            return match ? { ...b, layout: match } : b;
          }),
        );
        showToast(`已一键整理为 ${strategy} 布局`);
      } catch (err) {
        showToast(`自动布局失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    const items = computeAutoLayout(bundles, strategy);
    setBundles((prev) =>
      prev.map((b) => {
        const match = items.find((i) => i.widgetId === b.package.manifest.id);
        return match ? { ...b, layout: match } : b;
      }),
    );
    showToast(`已一键整理为 ${strategy} 布局`);
  };

  const handleExportWidget = async (widgetId: string) => {
    try {
      const exportedPath = await invoke<string>('export_widget_package', { widgetId });
      showToast(`已导出分享包：${exportedPath}`);
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteWidget = async (widgetId: string) => {
    const ok = window.confirm(`确认删除卡片 "${widgetId}" 及其本地状态？`);
    if (!ok) return;
    try {
      await invoke('delete_widget', { widgetId, confirmed: true });
      await loadWidgets();
      showToast(`已删除卡片 ${widgetId}`);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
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
            onClick={toggleAcpDrawer}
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

      {toast && <div className="hud-toast">{toast}</div>}

      <HybridCanvas
        bundles={bundles}
        states={states}
        tokens={activeTheme}
        windowHidden={windowHidden}
        lowPower={lowPower}
        pulseSignal={pulseSignal}
        onLayoutChange={handleLayoutChange}
        onAutoLayout={(s) => void handleAutoLayout(s)}
        onRemixWidget={handleRemixWidget}
        onExportWidget={(id) => void handleExportWidget(id)}
        onDeleteWidget={(id) => void handleDeleteWidget(id)}
      />

      <AcpDrawer
        open={acpOpen}
        runtime={runtime}
        agents={agents}
        agentPref={agentPref}
        targetWidget={targetWidget}
        onClearTarget={() => setTargetWidget(null)}
        onChangeAgentPref={handleUpdateAgentPref}
        onOpenSettings={() => setSettingsOpen(true)}
        onClose={() => {
          setAcpOpen(false);
          setTargetWidget(null);
        }}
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
        onNotify={showToast}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
};
