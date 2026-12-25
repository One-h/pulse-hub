import { useCallback, useEffect, useRef, useState } from 'react';
import { setHotkeyRecordingMode } from '@platform/api/desktop';
import type { EdgeDirection } from '@contracts';
import {
  formatHeldModifiers,
  keyboardEventToHotkey,
  type HotkeyKeyboardEventLike,
} from '../model/desktopConfig';

export type HotkeyRecordingTarget = 'global' | 'quickCapture' | EdgeDirection | null;
export type ActiveHotkeyRecordingTarget = Exclude<HotkeyRecordingTarget, null>;

let activeHotkeyRecorderCount = 0;

export function isHotkeyRecordingActive(): boolean {
  return activeHotkeyRecorderCount > 0;
}

export type HotkeyRecordingAction =
  | { kind: 'cancel' }
  | { kind: 'clear' }
  | { kind: 'capture'; hotkey: string }
  | { kind: 'modifiers'; preview: string | null };

export function resolveRecordingKeyDown(
  e: HotkeyKeyboardEventLike,
  platformHint?: string,
): HotkeyRecordingAction {
  const hasModifiers = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
  if (!hasModifiers) {
    if (e.code === 'Escape' || e.key === 'Escape' || e.key === 'Esc') {
      return { kind: 'cancel' };
    }
    if (
      e.code === 'Backspace' ||
      e.code === 'Delete' ||
      e.key === 'Backspace' ||
      e.key === 'Delete'
    ) {
      return { kind: 'clear' };
    }
  }

  const combo = keyboardEventToHotkey(e, platformHint);
  if (combo) {
    return { kind: 'capture', hotkey: combo };
  }

  return { kind: 'modifiers', preview: formatHeldModifiers(e, platformHint) };
}

export interface SyncHotkeyRecordingModeOptions {
  tauriRuntime?: boolean;
  invokeFn?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export async function syncHotkeyRecordingMode(
  active: boolean,
  options: SyncHotkeyRecordingModeOptions = {},
): Promise<boolean> {
  if (options.tauriRuntime === false) {
    return false;
  }
  try {
    if (options.invokeFn) {
      await options.invokeFn('set_hotkey_recording_mode', { active });
      return true;
    }
    return await setHotkeyRecordingMode(active);
  } catch {
    return false;
  }
}

export interface UseHotkeyRecorderParams {
  onCapture: (target: ActiveHotkeyRecordingTarget, hotkey: string) => void;
  onClear: (target: ActiveHotkeyRecordingTarget) => void;
}

export function useHotkeyRecorder({ onCapture, onClear }: UseHotkeyRecorderParams) {
  const [recordingTarget, setRecordingTarget] = useState<HotkeyRecordingTarget>(null);
  const [heldModifiers, setHeldModifiers] = useState<string | null>(null);
  const recordingTargetRef = useRef<HotkeyRecordingTarget>(null);
  const globalInputRef = useRef<HTMLInputElement | null>(null);
  const quickCaptureInputRef = useRef<HTMLInputElement | null>(null);
  const edgeInputRefs = useRef<Partial<Record<EdgeDirection, HTMLInputElement | null>>>({});
  const pausedInTauriRef = useRef(false);
  const activeCountedRef = useRef(false);

  const setActiveFlag = useCallback((active: boolean) => {
    if (active && !activeCountedRef.current) {
      activeCountedRef.current = true;
      activeHotkeyRecorderCount += 1;
    } else if (!active && activeCountedRef.current) {
      activeCountedRef.current = false;
      activeHotkeyRecorderCount = Math.max(0, activeHotkeyRecorderCount - 1);
    }
  }, []);

  const onCaptureRef = useRef(onCapture);
  onCaptureRef.current = onCapture;
  const onClearRef = useRef(onClear);
  onClearRef.current = onClear;

  const getInputForTarget = useCallback((target: ActiveHotkeyRecordingTarget) => {
    if (target === 'global') return globalInputRef.current;
    if (target === 'quickCapture') return quickCaptureInputRef.current;
    return edgeInputRefs.current[target] ?? null;
  }, []);

  const stopRecording = useCallback(
    (expectedTarget?: ActiveHotkeyRecordingTarget) => {
      const current = recordingTargetRef.current;
      if (current === null) return;
      if (expectedTarget && current !== expectedTarget) return;
      recordingTargetRef.current = null;
      setActiveFlag(false);
      setRecordingTarget(null);
      setHeldModifiers(null);
      const input = getInputForTarget(current);
      if (typeof document !== 'undefined' && input && document.activeElement === input) {
        input.blur();
      }
    },
    [getInputForTarget, setActiveFlag],
  );

  const startRecording = useCallback(
    (target: ActiveHotkeyRecordingTarget) => {
      recordingTargetRef.current = target;
      setActiveFlag(true);
      setRecordingTarget(target);
      setHeldModifiers(null);
      const input = getInputForTarget(target);
      if (input && typeof document !== 'undefined' && document.activeElement !== input) {
        input.focus();
      }
    },
    [getInputForTarget, setActiveFlag],
  );

  const toggleRecording = useCallback(
    (target: ActiveHotkeyRecordingTarget) => {
      if (recordingTargetRef.current === target) {
        stopRecording(target);
      } else {
        startRecording(target);
      }
    },
    [startRecording, stopRecording],
  );

  const isRecording = recordingTarget !== null;

  useEffect(() => {
    if (isRecording && !pausedInTauriRef.current) {
      pausedInTauriRef.current = true;
      void syncHotkeyRecordingMode(true);
    } else if (!isRecording && pausedInTauriRef.current) {
      pausedInTauriRef.current = false;
      void syncHotkeyRecordingMode(false);
    }
  }, [isRecording]);

  useEffect(() => {
    return () => {
      setActiveFlag(false);
      if (pausedInTauriRef.current) {
        pausedInTauriRef.current = false;
        void syncHotkeyRecordingMode(false);
      }
    };
  }, [setActiveFlag]);

  useEffect(() => {
    if (recordingTarget === null) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const action = resolveRecordingKeyDown(e);
      if (action.kind === 'cancel') {
        stopRecording(recordingTarget);
        return;
      }
      if (action.kind === 'clear') {
        onClearRef.current(recordingTarget);
        stopRecording(recordingTarget);
        return;
      }
      if (action.kind === 'capture') {
        onCaptureRef.current(recordingTarget, action.hotkey);
        stopRecording(recordingTarget);
        return;
      }
      setHeldModifiers(action.preview);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      setHeldModifiers(formatHeldModifiers(e));
    };

    const handleWindowBlur = () => {
      stopRecording();
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('keyup', handleKeyUp, { capture: true });
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      window.removeEventListener('keyup', handleKeyUp, { capture: true });
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [recordingTarget, stopRecording]);

  return {
    recordingTarget,
    recordingHotkey: recordingTarget === 'global',
    recordingQuickCapture: recordingTarget === 'quickCapture',
    recordingEdge:
      recordingTarget && recordingTarget !== 'global' && recordingTarget !== 'quickCapture'
        ? recordingTarget
        : null,
    heldModifiers,
    globalInputRef,
    quickCaptureInputRef,
    edgeInputRefs,
    startRecording,
    stopRecording,
    toggleRecording,
  };
}
