import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import { AcpDrawer } from './components/AcpDrawer';
import { HybridCanvas, type PulseSignal } from './components/HybridCanvas';
import { ImportModal } from './components/ImportModal';
import { SecretsModal } from './components/SecretsModal';
import type {
  BusEvent,
  CanvasLayoutItem,
  RuntimeInfo,
  WidgetBundleDto,
} from './generated/protocol';

export const App: React.FC = () => {
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const [windowHidden, setWindowHidden] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);

  const [acpOpen, setAcpOpen] = useState(false);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const loadWidgets = async () => {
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
      setBootstrapError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAcpOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let unlistenVisibility: (() => void) | null = null;

    const bootstrap = async () => {
      try {
        const info = await invoke<RuntimeInfo>('get_runtime_info');
        setRuntime(info);
        await loadWidgets();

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

          setBundles((currentBundles) => {
            for (const b of currentBundles) {
              const id = b.package.manifest.id;
              if (!b.package.manifest.topics.includes(event.topic)) continue;
              const logicCode = b.package.logicJs;

              setPulseSignal({
                id: Date.now() + Math.random(),
                widgetId: id,
                color: '#38bdf8',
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

        unlistenVisibility = await listen<boolean>('window-visibility-changed', (ev) => {
          setWindowHidden(!ev.payload);
        });
      } catch (err) {
        setBootstrapError(err instanceof Error ? err.message : String(err));
      }
    };

    void bootstrap();
    return () => {
      ws?.close();
      unlistenVisibility?.();
    };
  }, []);

  const handleLayoutChange = (item: CanvasLayoutItem) => {
    setBundles((prev) =>
      prev.map((b) =>
        b.package.manifest.id === item.widgetId ? { ...b, layout: item } : b,
      ),
    );
    void invoke('save_layout', { item }).catch(() => {});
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
  };

  return (
    <div className="app-shell">
      <header className="hud-bar">
        <div className="hud-brand">Pulse Hub</div>
        <div className="hud-meta">
          {runtime ? (
            <>
              <span>Push: {runtime.baseUrl}/api/v1/push/:topic</span>
              <span>MCP: {runtime.mcpUrl}</span>
            </>
          ) : bootstrapError ? (
            <span style={{ color: '#fda4af' }}>Init error: {bootstrapError}</span>
          ) : (
            <span>Connecting to local Pulse Hub…</span>
          )}
        </div>
        <div className="hud-actions">
          <button type="button" onClick={() => setImportOpen(true)} disabled={!runtime}>
            导入插件
          </button>
          <button type="button" onClick={() => setSecretsOpen(true)} disabled={!runtime}>
            密钥库
          </button>
          <button type="button" onClick={() => void simulatePush()} disabled={!runtime}>
            Test Push
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setAcpOpen((prev) => !prev)}
            title="快捷键 Cmd/Ctrl + K"
          >
            Agent (ACP)
          </button>
        </div>
      </header>

      {toast && <div className="hud-toast">{toast}</div>}

      <HybridCanvas
        bundles={bundles}
        states={states}
        windowHidden={windowHidden}
        pulseSignal={pulseSignal}
        onLayoutChange={handleLayoutChange}
        onExportWidget={(id) => void handleExportWidget(id)}
        onDeleteWidget={(id) => void handleDeleteWidget(id)}
      />

      <AcpDrawer open={acpOpen} runtime={runtime} onClose={() => setAcpOpen(false)} />
      <SecretsModal open={secretsOpen} onClose={() => setSecretsOpen(false)} />
      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onInstalled={() => {
          void loadWidgets();
          showToast('插件包已校验并安装上墙');
        }}
      />
    </div>
  );
};
