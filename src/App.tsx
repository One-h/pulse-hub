import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import { AcpDrawer } from './components/AcpDrawer';
import { HybridCanvas, type PulseSignal } from './components/HybridCanvas';
import { ImportModal } from './components/ImportModal';
import { SecretsModal } from './components/SecretsModal';
import { SettingsModal } from './components/SettingsModal';
import type {
  BusEvent,
  CanvasLayoutItem,
  RuntimeInfo,
  WidgetBundleDto,
} from './generated/protocol';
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
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    applyThemeTokensToDom(activeTheme);
    saveThemeId(themeId);
  }, [activeTheme, themeId]);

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
      setBootstrapError(err instanceof Error ? err.message : String(err));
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
    if (!isTauriRuntime()) return;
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
    if (isTauriRuntime()) {
      void invoke('save_layout', { item }).catch(() => {});
    }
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

  const copyEndpoint = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    showToast('已复制本地 Push 接口地址');
  };

  return (
    <div className="app-shell">
      <header className="hud-dock">
        <div className="hud-left">
          <span className="hud-brand-mark" />
          <span className="hud-brand">Pulse Hub</span>
          {runtime ? (
            <button
              type="button"
              className="hud-status-pill"
              onClick={() => void copyEndpoint()}
              title="点击复制 Push 推送地址"
            >
              <span className="status-dot online" />
              <span>{runtime.baseUrl.replace('http://', '')}</span>
            </button>
          ) : bootstrapError ? (
            <span className="hud-error-pill">{bootstrapError}</span>
          ) : (
            <span className="hud-status-pill">Browser Preview</span>
          )}
        </div>

        <nav className="hud-actions">
          <button type="button" className="dock-btn" onClick={() => setImportOpen(true)} disabled={!runtime}>
            导入
          </button>
          <button type="button" className="dock-btn" onClick={() => setSecretsOpen(true)} disabled={!runtime}>
            密钥
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={() => setSettingsOpen(true)}
            title="主题与 Design Tokens (⌘,)"
          >
            主题 · {activeTheme.name}
          </button>
          <button type="button" className="dock-btn" onClick={() => void simulatePush()} disabled={!runtime}>
            Test Push
          </button>
          <button
            type="button"
            className={`dock-btn dock-btn-primary ${acpOpen ? 'active' : ''}`}
            onClick={() => setAcpOpen((prev) => !prev)}
            title="呼出 Agent (⌘K)"
          >
            Agent <kbd>⌘K</kbd>
          </button>
        </nav>
      </header>

      {toast && <div className="hud-toast">{toast}</div>}

      <HybridCanvas
        bundles={bundles}
        states={states}
        tokens={activeTheme}
        windowHidden={windowHidden}
        pulseSignal={pulseSignal}
        onLayoutChange={handleLayoutChange}
        onExportWidget={(id) => void handleExportWidget(id)}
        onDeleteWidget={(id) => void handleDeleteWidget(id)}
      />

      <AcpDrawer open={acpOpen} runtime={runtime} onClose={() => setAcpOpen(false)} />
      <SecretsModal open={secretsOpen} onClose={() => setSecretsOpen(false)} />
      <SettingsModal
        open={settingsOpen}
        activeTheme={activeTheme}
        onSelectTheme={setThemeId}
        onClose={() => setSettingsOpen(false)}
      />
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
