import { createContext, useContext } from 'react';

export const DEVELOPER_MODE_STORAGE_KEY = 'pulse-hub:developer-mode';

export function loadDeveloperMode(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    const raw = window.localStorage.getItem(DEVELOPER_MODE_STORAGE_KEY);
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

export function saveDeveloperMode(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(DEVELOPER_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export const DeveloperModeContext = createContext<boolean>(false);

/**
 * Resolve effective Developer Mode state, allowing explicit component prop overrides
 * in unit tests or isolated previews while defaulting to false in normal usage.
 */
export function useDeveloperMode(override?: boolean): boolean {
  const fromContext = useContext(DeveloperModeContext);
  return override ?? fromContext;
}
