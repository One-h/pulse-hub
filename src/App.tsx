import React from 'react';
import { AppHudHeader, getHudDragRegion } from './components/AppHudHeader';
import { AppModals } from './components/AppModals';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import type { EdgeDirection } from './generated/protocol';
import { I18nProvider } from './i18n';
import { AppRuntimeProvider } from './state/AppRuntimeProvider';
import { AppWorkspaceProvider, useAppWorkspace } from './state/AppWorkspaceContext';
import { DeveloperModeContext } from './theme/developerMode';

export { getHudDragRegion };

export interface AppProps {
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
}

const AppShellLayout: React.FC = React.memo(function AppShellLayout() {
  const { desktop, overlays, handleChangeLocalePreference } = useAppWorkspace();

  return (
    <I18nProvider
      localePreference={desktop.localePreference}
      resolvedLocale={desktop.resolvedLocale}
      onChangeLocalePreference={handleChangeLocalePreference}
    >
      <DeveloperModeContext.Provider value={overlays.developerMode}>
        <div
          className={`app-shell ${desktop.desktopSettings.framelessGlass ? 'glass-mode' : ''} ${
            desktop.activeEdge ? `edge-drawer-mode edge-drawer-${desktop.activeEdge}` : ''
          }`}
          data-edge-mode={desktop.activeEdge ?? 'standard'}
          data-developer-mode={overlays.developerMode ? 'true' : 'false'}
        >
          <AppHudHeader />
          <CanvasWorkspace />
          <AppModals />
        </div>
      </DeveloperModeContext.Provider>
    </I18nProvider>
  );
});

export const App: React.FC<AppProps> = ({
  initialActiveEdge = null,
  initialFramelessGlass,
}) => (
  <AppRuntimeProvider>
    <AppWorkspaceProvider
      initialActiveEdge={initialActiveEdge}
      initialFramelessGlass={initialFramelessGlass}
    >
      <AppShellLayout />
    </AppWorkspaceProvider>
  </AppRuntimeProvider>
);
