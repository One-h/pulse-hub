import React from 'react';
import { AppHudHeader, getHudDragRegion } from './AppHudHeader';
import { AppModals } from './AppModals';
import { CanvasWorkspace, registerWorkspaceCardKinds, registerWorkspaceExtensions } from './workspace';
import type { EdgeDirection } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { AppRuntimeProvider } from './AppRuntimeProvider';
import { AppWorkspaceProvider, useAppWorkspace } from './AppWorkspaceContext';
import { openExternalUrl } from '@features/desktop';
import { getRuntimeMode } from '@platform/runtime';
import { DeveloperModeContext } from '@shared/lib/developerMode';
import { registerExternalLinkRuntime } from '@shared/lib/externalUrl';

registerWorkspaceCardKinds();
registerWorkspaceExtensions();

registerExternalLinkRuntime({
  isTauriDesktopRuntime: () => getRuntimeMode() === 'tauri',
  openExternalUrl,
});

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
