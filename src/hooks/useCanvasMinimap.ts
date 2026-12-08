import { useCallback, useState } from 'react';
import {
  loadMinimapPreferences,
  saveMinimapCollapsed,
  saveMinimapVisible,
} from '../canvas-runtime/minimapGeometry';

/**
 * Manages persisted user preferences for the Canvas Minimap:
 * - `visible`: show/hide toggle controllable via Cmd+K Command Palette
 * - `collapsed`: compact icon vs. expanded overview map toggle on the minimap itself
 */
export function useCanvasMinimap() {
  const [visible, setVisibleState] = useState<boolean>(() => loadMinimapPreferences().visible);
  const [collapsed, setCollapsedState] = useState<boolean>(
    () => loadMinimapPreferences().collapsed,
  );

  const setMinimapVisible = useCallback((next: boolean) => {
    setVisibleState(next);
    saveMinimapVisible(next);
  }, []);

  const setMinimapCollapsed = useCallback((next: boolean) => {
    setCollapsedState(next);
    saveMinimapCollapsed(next);
  }, []);

  const toggleMinimapVisible = useCallback(() => {
    setVisibleState((prev) => {
      const next = !prev;
      saveMinimapVisible(next);
      // When explicitly showing a hidden minimap from Command Palette, ensure it opens expanded.
      if (next) {
        setCollapsedState(false);
        saveMinimapCollapsed(false);
      }
      return next;
    });
  }, []);

  const toggleMinimapCollapsed = useCallback(() => {
    setCollapsedState((prev) => {
      const next = !prev;
      saveMinimapCollapsed(next);
      return next;
    });
  }, []);

  return {
    visible,
    collapsed,
    setMinimapVisible,
    setMinimapCollapsed,
    toggleMinimapVisible,
    toggleMinimapCollapsed,
  };
}
