import React, { useCallback, useEffect, useState } from 'react';
import type { EdgeDirection } from '@contracts';
import {
  useHotkeyRecorder,
  type ActiveHotkeyRecordingTarget,
} from '../hooks/useHotkeyRecorder';
import { resolveCanvasDisplayName, useI18n } from '@shared/i18n';
import './hotkey-recorder.css';
import {
  EDGE_DIRECTIONS,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
  getEdgeDirectionMeta,
} from '@shared/config/desktopSettings';
import {
  formatHotkeyDisplay,
  getHotkeyPresets,
} from '../model/desktopConfig';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { InfoTip } from '@shared/ui/InfoTip';
import type { SettingsTabContext } from '@shared/ui/settings-kit';

export const DesktopTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  hotkeyRegistered,
  hotkeyError,
  edgeHotkeys = null,
  edgeErrors = {},
  activeEdge = null,
  developerMode,
  canvases,
  savingDesktop,
  applyDesktopPatch,
  applyEdgeSlotPatch,
  onSummonEdge,
  onSwitchCanvas,
  onCreateCanvas,
  onDeleteCanvas,
  onToggleWindowVisibility,
}) => {
  const { resolvedLocale, t } = useI18n();
  const dt = t.desktopTab;
  const ap = t.appearanceTab;
  const hotkeyPresets = getHotkeyPresets(resolvedLocale);
  const isDevMode = useDeveloperMode(developerMode);
  const globalHotkey = desktopSettings.globalHotkey ?? '';
  const [hotkeyDraft, setHotkeyDraft] = useState(globalHotkey);
  const [edgeHotkeyDrafts, setEdgeHotkeyDrafts] = useState<Record<EdgeDirection, string>>(() => ({
    left: desktopSettings.edgeSummon?.left?.hotkey ?? '',
    right: desktopSettings.edgeSummon?.right?.hotkey ?? '',
    top: desktopSettings.edgeSummon?.top?.hotkey ?? '',
    bottom: desktopSettings.edgeSummon?.bottom?.hotkey ?? '',
  }));
  const [newCanvasName, setNewCanvasName] = useState('');

  const handleCaptureHotkey = useCallback((target: ActiveHotkeyRecordingTarget, combo: string) => {
    if (target === 'global') {
      setHotkeyDraft(combo);
    } else {
      setEdgeHotkeyDrafts((prev) => ({ ...prev, [target]: combo }));
    }
  }, []);

  const handleClearHotkey = useCallback((target: ActiveHotkeyRecordingTarget) => {
    if (target === 'global') {
      setHotkeyDraft('');
    } else {
      setEdgeHotkeyDrafts((prev) => ({ ...prev, [target]: '' }));
    }
  }, []);

  const {
    recordingHotkey,
    recordingEdge,
    heldModifiers,
    globalInputRef,
    edgeInputRefs,
    startRecording,
    stopRecording,
    toggleRecording,
  } = useHotkeyRecorder({
    onCapture: handleCaptureHotkey,
    onClear: handleClearHotkey,
  });

  useEffect(() => {
    setHotkeyDraft(globalHotkey);
  }, [globalHotkey]);

  useEffect(() => {
    setEdgeHotkeyDrafts({
      left: desktopSettings.edgeSummon?.left?.hotkey ?? '',
      right: desktopSettings.edgeSummon?.right?.hotkey ?? '',
      top: desktopSettings.edgeSummon?.top?.hotkey ?? '',
      bottom: desktopSettings.edgeSummon?.bottom?.hotkey ?? '',
    });
  }, [desktopSettings.edgeSummon]);

  return (
    <div className="settings-stack" data-testid="settings-desktop-tab">
      <div className="settings-section-box" data-testid="desktop-window-behavior-section">
        <div className="token-inspector-title">{dt.windowSectionTitle}</div>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.alwaysOnTopTitle}
              {desktopSettings.alwaysOnTop && (
                <span className="theme-active-pill">{ap.alwaysOnTopPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{ap.alwaysOnTopDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="desktop-always-on-top-toggle"
            checked={desktopSettings.alwaysOnTop ?? false}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ alwaysOnTop: e.target.checked })}
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.framelessGlassTitle}
              <InfoTip text={ap.framelessGlassTip} />
              {desktopSettings.framelessGlass && (
                <span className="theme-active-pill">{ap.framelessGlassPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{ap.framelessGlassDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="desktop-frameless-glass-toggle"
            checked={desktopSettings.framelessGlass}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ framelessGlass: e.target.checked })}
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">{ap.closeToTrayTitle}</div>
            <div className="setting-toggle-desc">{ap.closeToTrayDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="desktop-close-to-tray-toggle"
            checked={desktopSettings.closeToTray}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ closeToTray: e.target.checked })}
          />
        </label>
      </div>

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">{dt.globalHotkeyTitle}</div>
          <span
            className={`hotkey-status-pill ${
              !desktopSettings.globalHotkeyEnabled
                ? 'muted'
                : runtime && !hotkeyRegistered
                  ? 'warn'
                  : 'ok'
            }`}
          >
            {!desktopSettings.globalHotkeyEnabled
              ? dt.statusDisabled
              : runtime
                ? hotkeyRegistered
                  ? dt.statusRegistered(formatHotkeyDisplay(globalHotkey))
                  : dt.statusConflict
                : dt.statusPreview(formatHotkeyDisplay(globalHotkey))}
          </span>
        </div>

        <p className="modal-hint">{dt.globalHotkeyDesc}</p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">{dt.enableGlobalHotkeyTitle}</div>
            <div className="setting-toggle-desc">
              {dt.currentConfigPrefix}
              {formatHotkeyDisplay(globalHotkey)}
              {isDevMode && (
                <>
                  {' '}
                  (<code>{globalHotkey}</code>)
                </>
              )}
            </div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.globalHotkeyEnabled ?? false}
            disabled={savingDesktop}
            onChange={(e) =>
              void applyDesktopPatch({ globalHotkeyEnabled: e.target.checked })
            }
          />
        </label>

        <div className="preset-row">
          {hotkeyPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`chip-btn ${hotkeyDraft === preset.value ? 'chip-btn-active' : ''}`}
              title={preset.description}
              onClick={() => {
                setHotkeyDraft(preset.value);
                stopRecording();
                void applyDesktopPatch({
                  globalHotkeyEnabled: true,
                  globalHotkey: preset.value,
                });
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="input-row">
          <input
            ref={globalInputRef}
            data-testid="global-hotkey-input"
            data-recording={recordingHotkey ? 'true' : 'false'}
            className={recordingHotkey ? 'hotkey-input-recording' : undefined}
            readOnly={recordingHotkey}
            value={
              recordingHotkey ? (heldModifiers ?? dt.recordingPlaceholder) : hotkeyDraft
            }
            onFocus={() => startRecording('global')}
            onBlur={() => stopRecording('global')}
            onChange={(e) => {
              if (!recordingHotkey) setHotkeyDraft(e.target.value);
            }}
            placeholder={dt.hotkeyPlaceholder}
            aria-label={dt.hotkeyInputAria}
          />
          <button
            type="button"
            data-testid="global-hotkey-record-btn"
            className={`ghost-btn ${recordingHotkey ? 'hotkey-record-btn-active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleRecording('global')}
          >
            {recordingHotkey ? dt.cancelRecord : dt.recordKey}
          </button>
          <button
            type="button"
            data-testid="global-hotkey-apply-btn"
            className="primary-btn"
            disabled={savingDesktop || !hotkeyDraft.trim()}
            onClick={() => {
              stopRecording();
              void applyDesktopPatch({
                globalHotkeyEnabled: true,
                globalHotkey: hotkeyDraft.trim(),
              });
            }}
          >
            {t.common.apply}
          </button>
        </div>

        {recordingHotkey && (
          <div className="hotkey-recording-hint" data-testid="hotkey-recording-hint" aria-live="polite">
            <span className="hotkey-recording-dot" aria-hidden="true" />
            <span>{heldModifiers ? `${heldModifiers} · ${dt.recordingHint}` : dt.recordingHint}</span>
          </div>
        )}

        {hotkeyError && (
          <div className="canvas-card-error" title={isDevMode ? hotkeyError : undefined}>
            {isDevMode
              ? hotkeyError
              : formatErrorFeedback(dt.hotkeyErrorSummary, hotkeyError, undefined, resolvedLocale)
                  .summary}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="edge-summon-section">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{dt.edgeSummonTitle}</span>
            <InfoTip text={dt.edgeSummonTip} />
          </div>
          {activeEdge && onSummonEdge && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onSummonEdge(null)}
            >
              {dt.restoreCenterWindow}
            </button>
          )}
        </div>

        <p className="modal-hint">{dt.edgeSummonDesc}</p>

        <div className="edge-summon-grid">
          {EDGE_DIRECTIONS.map((dir) => {
            const meta = getEdgeDirectionMeta(dir, resolvedLocale);
            const dirText = t.edgeDirections[dir];
            const slot = desktopSettings.edgeSummon?.[dir];
            const slotEnabled = slot?.enabled ?? false;
            const slotHotkey = slot?.hotkey ?? '';
            const draft = edgeHotkeyDrafts[dir] ?? slotHotkey;
            const regStatus = edgeHotkeys?.[dir];
            const slotError = edgeErrors[dir] ?? regStatus?.error ?? null;
            const isRecording = recordingEdge === dir;
            const isCurrentEdge = activeEdge === dir;

            const statusTone = !slotEnabled
              ? 'muted'
              : runtime && regStatus && !regStatus.registered
                ? 'warn'
                : 'ok';
            const statusLabel = !slotEnabled
              ? dt.statusDisabled
              : runtime
                ? regStatus?.registered
                  ? dt.statusRegistered(formatHotkeyDisplay(slotHotkey))
                  : dt.statusConflict
                : dt.statusPreview(formatHotkeyDisplay(slotHotkey || meta.defaultHotkey));

            return (
              <div
                key={dir}
                className={`edge-slot-card ${slotEnabled ? 'enabled' : ''} ${
                  isCurrentEdge ? 'active-edge' : ''
                }`}
                data-edge-slot={dir}
              >
                <div className="edge-slot-header">
                  <div className="edge-slot-title-group">
                    <span className="edge-slot-glyph" aria-hidden="true">
                      {meta.glyph}
                    </span>
                    <div>
                      <div className="setting-toggle-title">
                        <span>{meta.label}</span>
                        {isCurrentEdge && (
                          <span className="theme-active-pill">{dt.currentEdgePill}</span>
                        )}
                      </div>
                      <div className="edge-slot-desc">{meta.description}</div>
                    </div>
                  </div>

                  <div className="edge-slot-header-actions">
                    <span className={`hotkey-status-pill ${statusTone}`}>{statusLabel}</span>
                    {onSummonEdge && (
                      <button
                        type="button"
                        className="ghost-btn edge-test-btn"
                        onClick={() => onSummonEdge(dir)}
                        title={dirText.testTitle}
                      >
                        {dt.testSummon}
                      </button>
                    )}
                    <input
                      type="checkbox"
                      className="setting-switch"
                      aria-label={dirText.enableAria}
                      checked={slotEnabled}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          enabled: e.target.checked,
                          hotkey: draft.trim() || meta.defaultHotkey,
                        })
                      }
                    />
                  </div>
                </div>

                <div className="input-row">
                  <input
                    ref={(el) => {
                      edgeInputRefs.current[dir] = el;
                    }}
                    data-testid={`edge-hotkey-input-${dir}`}
                    data-recording={isRecording ? 'true' : 'false'}
                    className={isRecording ? 'hotkey-input-recording' : undefined}
                    readOnly={isRecording}
                    value={
                      isRecording
                        ? (heldModifiers ?? dt.recordingEdgePlaceholder)
                        : draft
                    }
                    onFocus={() => startRecording(dir)}
                    onBlur={() => stopRecording(dir)}
                    onChange={(e) => {
                      if (!isRecording) {
                        const val = e.target.value;
                        setEdgeHotkeyDrafts((prev) => ({ ...prev, [dir]: val }));
                      }
                    }}
                    placeholder={`${dt.edgePlaceholderPrefix}${isDevMode ? meta.defaultHotkey : formatHotkeyDisplay(meta.defaultHotkey)}`}
                    aria-label={dirText.hotkeyInputAria}
                  />
                  <button
                    type="button"
                    data-testid={`edge-hotkey-record-btn-${dir}`}
                    className={`ghost-btn ${isRecording ? 'hotkey-record-btn-active' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => toggleRecording(dir)}
                  >
                    {isRecording ? dt.cancelShort : dt.recordShort}
                  </button>
                  <button
                    type="button"
                    data-testid={`edge-hotkey-apply-btn-${dir}`}
                    className="primary-btn"
                    disabled={savingDesktop || !draft.trim()}
                    onClick={() => {
                      stopRecording(dir);
                      void applyEdgeSlotPatch(dir, {
                        enabled: true,
                        hotkey: draft.trim(),
                      });
                    }}
                  >
                    {t.common.apply}
                  </button>
                </div>

                {isRecording && (
                  <div
                    className="hotkey-recording-hint"
                    data-testid={`edge-hotkey-recording-hint-${dir}`}
                    aria-live="polite"
                  >
                    <span className="hotkey-recording-dot" aria-hidden="true" />
                    <span>
                      {heldModifiers ? `${heldModifiers} · ${dt.recordingHint}` : dt.recordingHint}
                    </span>
                  </div>
                )}

                <div className="edge-slot-controls">
                  <label className="edge-control-field">
                    <span className="edge-control-label">{dt.boundCanvasLabel}</span>
                    <select
                      className="edge-select"
                      aria-label={dirText.canvasAria}
                      value={
                        slot?.canvasId && canvases.some((c) => c.id === slot.canvasId) ? slot.canvasId : 'default'
                      }
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, { canvasId: e.target.value })
                      }
                    >
                      {canvases.map((c) => (
                        <option key={c.id} value={c.id}>
                          {resolveCanvasDisplayName(c, resolvedLocale)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="edge-control-field">
                    <span className="edge-control-label">
                      {meta.axisLabel}: <code>{slot?.sizePercent ?? 35}%</code>
                    </span>
                    <input
                      type="range"
                      className="edge-range"
                      min={EDGE_SIZE_MIN_PERCENT}
                      max={EDGE_SIZE_MAX_PERCENT}
                      step={1}
                      aria-label={`${meta.label} ${meta.axisLabel}`}
                      value={slot?.sizePercent ?? 35}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          sizePercent: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>

                <div className="edge-toggle-pair">
                  <label className="edge-mini-check">
                    <input
                      type="checkbox"
                      checked={slot?.autoHideOnBlur ?? false}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          autoHideOnBlur: e.target.checked,
                        })
                      }
                    />
                    <span>{dt.autoHideOnBlur}</span>
                  </label>

                  <label className="edge-mini-check">
                    <input
                      type="checkbox"
                      checked={slot?.autoAdaptLayout ?? false}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          autoAdaptLayout: e.target.checked,
                        })
                      }
                    />
                    <span>{dt.autoAdaptLayout}</span>
                  </label>
                </div>

                {slotError && (
                  <div className="canvas-card-error edge-slot-error" title={isDevMode ? slotError : undefined}>
                    {isDevMode
                      ? slotError
                      : formatErrorFeedback(
                          dt.edgeHotkeyErrorSummary,
                          slotError,
                          undefined,
                          resolvedLocale,
                        ).summary}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{dt.traySectionTitle}</span>
            <InfoTip text={dt.traySectionTip} />
          </div>
          <button
            type="button"
            className="ghost-btn"
            onClick={onToggleWindowVisibility}
            disabled={!runtime}
            title={dt.hideToTrayTestTitle}
          >
            {dt.hideToTrayTestBtn}
          </button>
        </div>
        <p className="modal-hint">{dt.traySectionDesc}</p>

        <div className="canvas-manage-list">
          {canvases.map((c) => {
            const isActive = c.id === desktopSettings.activeCanvasId;
            return (
              <div key={c.id} className={`secret-row ${isActive ? 'canvas-row-active' : ''}`}>
                <button
                  type="button"
                  className="canvas-row-select"
                  onClick={() => onSwitchCanvas(c.id)}
                >
                  <span>{resolveCanvasDisplayName(c, resolvedLocale)}</span>
                  {isDevMode && <code className="canvas-row-id">{c.id}</code>}
                  {isActive && <span className="theme-active-pill">{dt.currentCanvasPill}</span>}
                </button>
                {c.id !== 'default' && (
                  <button
                    type="button"
                    className="danger-btn"
                    data-testid={`settings-canvas-delete-${c.id}`}
                    onClick={() => onDeleteCanvas(c.id)}
                  >
                    {t.common.delete}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <form
          className="secret-form"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = newCanvasName.trim();
            if (!trimmed) return;
            onCreateCanvas(trimmed);
            setNewCanvasName('');
          }}
        >
          <input
            value={newCanvasName}
            onChange={(e) => setNewCanvasName(e.target.value)}
            placeholder={dt.newCanvasPlaceholder}
            aria-label={dt.newCanvasInputAria}
          />
          <button type="submit" className="primary-btn" disabled={!newCanvasName.trim()}>
            {dt.createCanvasBtn}
          </button>
        </form>
      </div>
    </div>
  );
};
