import React, { createContext, useContext, useState } from 'react';
import { AcpRuntimeStoreContext, createAcpRuntimeStore, type AcpRuntimeStore } from '../state/acpRuntimeStore';
import { AppCoordinatorContext, createAppCoordinator, type AppCoordinator } from './appCoordinator';
import { createPulseFeedStore, PulseFeedStoreContext, type PulseFeedStore } from '../state/pulseFeedStore';
import {
  createWidgetRuntimeStore,
  WidgetRuntimeStoreContext,
  type WidgetRuntimeStore,
} from '../state/widgetRuntimeStore';
import { ViewportStoreContext } from '../state/ViewportContext';
import { createViewportStore, type ViewportStore } from '../state/viewportStore';

export interface AppRuntimeStores {
  widgetRuntimeStore: WidgetRuntimeStore;
  acpRuntimeStore: AcpRuntimeStore;
  pulseFeedStore: PulseFeedStore;
  viewportStore: ViewportStore;
  coordinator: AppCoordinator;
}

export function createAppRuntimeStores(
  overrides?: Partial<AppRuntimeStores>,
): AppRuntimeStores {
  return {
    widgetRuntimeStore: overrides?.widgetRuntimeStore ?? createWidgetRuntimeStore(),
    acpRuntimeStore: overrides?.acpRuntimeStore ?? createAcpRuntimeStore(),
    pulseFeedStore: overrides?.pulseFeedStore ?? createPulseFeedStore(),
    viewportStore: overrides?.viewportStore ?? createViewportStore(),
    coordinator: overrides?.coordinator ?? createAppCoordinator(),
  };
}

export const AppRuntimeContext = createContext<AppRuntimeStores | null>(null);

export function useAppRuntimeStores(): AppRuntimeStores {
  const stores = useContext(AppRuntimeContext);
  if (!stores) {
    throw new Error('useAppRuntimeStores must be used inside <AppRuntimeProvider>');
  }
  return stores;
}

export interface AppRuntimeProviderProps {
  stores?: Partial<AppRuntimeStores>;
  children: React.ReactNode;
}

/**
 * Provides isolated per-app-tree external runtime stores (`widgetRuntimeStore`,
 * `acpRuntimeStore`, `pulseFeedStore`) and the typed `AppCoordinator`.
 *
 * If an ancestor `AppRuntimeProvider` is already mounted and no explicit
 * `stores` override is passed, reuses the ancestor stores so tests can inject
 * and inspect live stores around `<App />` without altering `AppProps`.
 */
export const AppRuntimeProvider: React.FC<AppRuntimeProviderProps> = ({
  stores: overrides,
  children,
}) => {
  const parentStores = useContext(AppRuntimeContext);
  const [localStores] = useState<AppRuntimeStores>(() =>
    createAppRuntimeStores(overrides),
  );

  if (parentStores && !overrides) {
    return <>{children}</>;
  }

  return (
    <AppRuntimeContext.Provider value={localStores}>
      <AppCoordinatorContext.Provider value={localStores.coordinator}>
        <WidgetRuntimeStoreContext.Provider value={localStores.widgetRuntimeStore}>
          <AcpRuntimeStoreContext.Provider value={localStores.acpRuntimeStore}>
            <PulseFeedStoreContext.Provider value={localStores.pulseFeedStore}>
              <ViewportStoreContext.Provider value={localStores.viewportStore}>
                {children}
              </ViewportStoreContext.Provider>
            </PulseFeedStoreContext.Provider>
          </AcpRuntimeStoreContext.Provider>
        </WidgetRuntimeStoreContext.Provider>
      </AppCoordinatorContext.Provider>
    </AppRuntimeContext.Provider>
  );
};
