import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import { HybridCanvas } from './components/HybridCanvas';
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
          if (event.topic === 'hub.widget.updated' || event.topic === 'hub.widget.deleted') {
            await loadWidgets();
            return;
          }

          setBundles((currentBundles) => {
            for (const b of currentBundles) {
              const id = b.package.manifest.id;
              if (!b.package.manifest.topics.includes(event.topic)) continue;
              const logicCode = b.package.logicJs;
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
          <button type="button" onClick={() => void simulatePush()} disabled={!runtime}>
            Test Push
          </button>
        </div>
      </header>
      <HybridCanvas
        bundles={bundles}
        states={states}
        windowHidden={windowHidden}
        onLayoutChange={handleLayoutChange}
      />
    </div>
  );
};
