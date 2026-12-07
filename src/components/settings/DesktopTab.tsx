import React, { useCallback, useEffect, useState } from 'react';
import type { EdgeDirection } from '../../generated/protocol';
import {
  useHotkeyRecorder,
  type ActiveHotkeyRecordingTarget,
} from '../../hooks/useHotkeyRecorder';
import { resolveCanvasDisplayName, useI18n } from '../../i18n';
import '../../styles/app-update.css';
import '../../styles/hotkey-recorder.css';
import {
  EDGE_DIRECTIONS,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
  formatHotkeyDisplay,
  getEdgeDirectionMeta,
  getHotkeyPresets,
} from '../../theme/desktopConfig';
import { useDeveloperMode } from '../../theme/developerMode';
import { formatErrorFeedback } from '../../theme/errorFeedback';
import { InfoTip } from '../ui/InfoTip';
import type { SettingsTabContext } from './types';

export const DesktopTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  hotkeyRegistered,
  hotkeyError,
  edgeHotkeys = null,
  edgeErrors = {},
  activeEdge = null,
  developerMode,
  appUpdateState,
  onCheckAppUpdate,
  onOpenAppUpdateModal,
  onClearSkippedUpdateVersion,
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
  const hotkeyPresets = getHotkeyPresets(resolvedLocale);
  const isDevMode = useDeveloperMode(developerMode);
  const [hotkeyDraft, setHotkeyDraft] = useState(desktopSettings.globalHotkey);
  const [edgeHotkeyDrafts, setEdgeHotkeyDrafts] = useState<Record<EdgeDirection, string>>(() => ({
    left: desktopSettings.edgeSummon.left.hotkey,
    right: desktopSettings.edgeSummon.right.hotkey,
    top: desktopSettings.edgeSummon.top.hotkey,
    bottom: desktopSettings.edgeSummon.bottom.hotkey,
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
    setHotkeyDraft(desktopSettings.globalHotkey);
  }, [desktopSettings.globalHotkey]);

  useEffect(() => {
    setEdgeHotkeyDrafts({
      left: desktopSettings.edgeSummon.left.hotkey,
      right: desktopSettings.edgeSummon.right.hotkey,
      top: desktopSettings.edgeSummon.top.hotkey,
      bottom: desktopSettings.edgeSummon.bottom.hotkey,
    });
  }, [desktopSettings.edgeSummon]);

  return (
    <div className="settings-stack">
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
                  ? dt.statusRegistered(formatHotkeyDisplay(desktopSettings.globalHotkey))
                  : dt.statusConflict
                : dt.statusPreview(formatHotkeyDisplay(desktopSettings.globalHotkey))}
          </span>
        </div>

        <p className="modal-hint">{dt.globalHotkeyDesc}</p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">{dt.enableGlobalHotkeyTitle}</div>
            <div className="setting-toggle-desc">
              {dt.currentConfigPrefix}
              {formatHotkeyDisplay(desktopSettings.globalHotkey)}
              {isDevMode && (
                <>
                  {' '}
                  (<code>{desktopSettings.globalHotkey}</code>)
                </>
              )}
            </div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.globalHotkeyEnabled}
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
            const slot = desktopSettings.edgeSummon[dir];
            const draft = edgeHotkeyDrafts[dir] ?? slot.hotkey;
            const regStatus = edgeHotkeys?.[dir];
            const slotError = edgeErrors[dir] ?? regStatus?.error ?? null;
            const isRecording = recordingEdge === dir;
            const isCurrentEdge = activeEdge === dir;

            const statusTone = !slot.enabled
              ? 'muted'
              : runtime && regStatus && !regStatus.registered
                ? 'warn'
                : 'ok';
            const statusLabel = !slot.enabled
              ? dt.statusDisabled
              : runtime
                ? regStatus?.registered
                  ? dt.statusRegistered(formatHotkeyDisplay(slot.hotkey))
                  : dt.statusConflict
                : dt.statusPreview(formatHotkeyDisplay(slot.hotkey || meta.defaultHotkey));

            return (
              <div
                key={dir}
                className={`edge-slot-card ${slot.enabled ? 'enabled' : ''} ${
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
                      checked={slot.enabled}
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
                        canvases.some((c) => c.id === slot.canvasId) ? slot.canvasId : 'default'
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
                      {meta.axisLabel}: <code>{slot.sizePercent}%</code>
                    </span>
                    <input
                      type="range"
                      className="edge-range"
                      min={EDGE_SIZE_MIN_PERCENT}
                      max={EDGE_SIZE_MAX_PERCENT}
                      step={1}
                      aria-label={`${meta.label} ${meta.axisLabel}`}
                      value={slot.sizePercent}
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
                      checked={slot.autoHideOnBlur}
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
                      checked={slot.autoAdaptLayout}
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

      {appUpdateState && (
        <div className="settings-section-box" data-testid="settings-updater-section">
          <div className="settings-updater-header">
            <div className="settings-updater-version-row">
              <div className="token-inspector-title" style={{ marginBottom: 0 }}>
                {t.updater.settingsSectionTitle}
              </div>
              <span
                className="app-update-version-chip"
                data-testid="settings-updater-current-version"
              >
                {t.updater.settingsCurrentVersion(appUpdateState.currentVersion)}
              </span>
              <span
                className={`hotkey-status-pill ${
                  appUpdateState.status === 'ready_to_restart' ||
                  appUpdateState.status === 'up_to_date'
                    ? 'ok'
                    : appUpdateState.status === 'error'
                      ? 'warn'
                      : 'muted'
                }`}
                data-testid="settings-updater-status-pill"
              >
                {(() => {
                  switch (appUpdateState.status) {
                    case 'checking':
                      return t.updater.settingsStatusChecking;
                    case 'available':
                      return t.updater.settingsStatusAvailable(
                        appUpdateState.availableRelease?.version ?? '',
                      );
                    case 'downloading':
                      return t.updater.settingsStatusDownloading(
                        appUpdateState.progress?.percent ?? null,
                      );
                    case 'ready_to_restart':
                      return t.updater.settingsStatusReady;
                    case 'up_to_date':
                      return t.updater.settingsStatusUpToDate;
                    case 'error':
                      return t.updater.settingsStatusError;
                    default:
                      return runtime
                        ? t.updater.settingsStatusUpToDate
                        : t.updater.settingsStatusPreview;
                  }
                })()}
              </span>
            </div>

            <button
              type="button"
              className="ghost-btn"
              data-testid="settings-check-update-btn"
              disabled={appUpdateState.status === 'checking'}
              onClick={() => {
                if (
                  (appUpdateState.status === 'available' ||
                    appUpdateState.status === 'downloading' ||
                    appUpdateState.status === 'ready_to_restart') &&
                  onOpenAppUpdateModal
                ) {
                  onOpenAppUpdateModal();
                } else {
                  void onCheckAppUpdate?.();
                }
              }}
            >
              {appUpdateState.status === 'available' ||
              appUpdateState.status === 'downloading' ||
              appUpdateState.status === 'ready_to_restart'
                ? t.updater.settingsViewUpdateBtn
                : t.updater.settingsCheckBtn}
            </button>
          </div>

          <label className="setting-toggle-row">
            <div className="setting-toggle-copy">
              <div className="setting-toggle-title">{t.updater.settingsStartupToggleTitle}</div>
              <div className="setting-toggle-desc">{t.updater.settingsStartupToggleDesc}</div>
            </div>
            <input
              type="checkbox"
              className="setting-switch"
              data-testid="settings-check-updates-toggle"
              aria-label={t.updater.settingsStartupToggleTitle}
              checked={desktopSettings.checkUpdatesOnStartup}
              disabled={savingDesktop}
              onChange={(e) =>
                void applyDesktopPatch({ checkUpdatesOnStartup: e.target.checked })
              }
            />
          </label>

          {desktopSettings.skippedUpdateVersion && (
            <div className="settings-updater-skipped-row" data-testid="settings-updater-skipped-row">
              <span>{t.updater.settingsSkippedNote(desktopSettings.skippedUpdateVersion)}</span>
              {onClearSkippedUpdateVersion && (
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="settings-clear-skipped-update-btn"
                  onClick={() => void onClearSkippedUpdateVersion()}
                >
                  {t.updater.settingsClearSkipBtn}
                </button>
              )}
            </div>
          )}

          {!runtime && (
            <p className="modal-hint" data-testid="settings-updater-preview-hint">
              {t.updater.settingsPreviewHint}
            </p>
          )}

          {isDevMode && (
            <div className="app-update-dev-meta" data-testid="settings-updater-dev-meta">
              <div>
                {t.updater.devEndpointLabel}: <code>{appUpdateState.endpoint}</code>
              </div>
              <div>
                {t.updater.devSignatureStatusLabel}:{' '}
                <code>
                  {appUpdateState.updaterConfigured
                    ? t.updater.devSignatureConfigured
                    : t.updater.devSignatureFallback}
                </code>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
