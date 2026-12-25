import React, { useRef } from 'react';
import { resolveCanvasDisplayName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { useQuickCapture } from '../hooks/useQuickCapture';
import {
  isQuickCaptureSubmitKey,
  resolveQuickCaptureTabShortcut,
  truncateClipboardSnippet,
} from '../model/quickCapture';
import './quick-capture.css';

export const QuickCapturePanel: React.FC = () => {
  const { resolvedLocale, t } = useI18n();
  const qc = t.quickCapture;
  const isDevMode = useDeveloperMode();
  const dispatchTabRef = useRef<HTMLButtonElement | null>(null);
  const noteTabRef = useRef<HTMLButtonElement | null>(null);

  const state = useQuickCapture();

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      void state.dismiss();
      return;
    }
    const nextTab = resolveQuickCaptureTabShortcut(e);
    if (nextTab) {
      e.preventDefault();
      state.setMode(nextTab);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const nextMode = state.mode === 'dispatch_acp' ? 'canvas_note' : 'dispatch_acp';
      state.setMode(nextMode);
      (nextMode === 'dispatch_acp' ? dispatchTabRef : noteTabRef).current?.focus();
    }
  };

  const hasContextStrip = Boolean(state.clipboardText) || state.attachments.length > 0;

  return (
    <div className="qc-shell">
      <div
        className="qc-panel"
        role="dialog"
        aria-modal="true"
        aria-label={qc.dialogAria}
        data-testid="quick-capture-panel"
        data-mode={state.mode}
        onKeyDown={handlePanelKeyDown}
        onPaste={(e) => void state.handlePaste(e)}
      >
        <div className="qc-header">
          <div className="qc-tabs" role="tablist" aria-label={qc.tabsAria}>
            <button
              ref={dispatchTabRef}
              type="button"
              role="tab"
              id="qc-tab-dispatch"
              data-testid="qc-tab-dispatch"
              aria-selected={state.mode === 'dispatch_acp'}
              aria-controls="qc-panel-body"
              tabIndex={state.mode === 'dispatch_acp' ? 0 : -1}
              className={`qc-tab ${state.mode === 'dispatch_acp' ? 'is-active' : ''}`}
              onClick={() => state.setMode('dispatch_acp')}
              onKeyDown={handleTabKeyDown}
            >
              <span>{qc.tabDispatch}</span>
              <span className="qc-tab-kbd" aria-hidden="true">1</span>
            </button>
            <button
              ref={noteTabRef}
              type="button"
              role="tab"
              id="qc-tab-note"
              data-testid="qc-tab-note"
              aria-selected={state.mode === 'canvas_note'}
              aria-controls="qc-panel-body"
              tabIndex={state.mode === 'canvas_note' ? 0 : -1}
              className={`qc-tab ${state.mode === 'canvas_note' ? 'is-active' : ''}`}
              onClick={() => state.setMode('canvas_note')}
              onKeyDown={handleTabKeyDown}
            >
              <span>{qc.tabNote}</span>
              <span className="qc-tab-kbd" aria-hidden="true">2</span>
            </button>
          </div>

          <div className="qc-header-actions">
            <button
              type="button"
              className="qc-tool-btn"
              data-testid="qc-screenshot-btn"
              title={qc.screenshotTitle}
              disabled={state.capturingScreenshot || state.submitting}
              onClick={() => void state.captureScreenshot()}
            >
              <span aria-hidden="true">⌗</span>
              <span>{qc.screenshotBtn}</span>
            </button>
            <button
              type="button"
              className="qc-icon-btn"
              data-testid="qc-refresh-clipboard-btn"
              title={qc.refreshClipboardTitle}
              aria-label={qc.refreshClipboardTitle}
              disabled={state.refreshingClipboard || state.submitting}
              onClick={() => void state.refreshClipboard()}
            >
              ↻
            </button>
            <button
              type="button"
              className="qc-icon-btn"
              data-testid="qc-close-btn"
              title={qc.closeTitle}
              aria-label={qc.closeTitle}
              onClick={() => void state.dismiss()}
            >
              ✕
            </button>
          </div>
        </div>

        <div
          id="qc-panel-body"
          className="qc-body"
          role="tabpanel"
          aria-labelledby={state.mode === 'dispatch_acp' ? 'qc-tab-dispatch' : 'qc-tab-note'}
        >
          {state.mode === 'canvas_note' && (
            <input
              type="text"
              className="qc-title-input"
              data-testid="qc-note-title-input"
              value={state.noteTitle}
              onChange={(e) => state.setNoteTitle(e.target.value)}
              placeholder={qc.noteTitlePlaceholder}
              disabled={state.submitting}
            />
          )}

          <textarea
            ref={state.textareaRef}
            className="qc-textarea"
            data-testid="qc-text-input"
            value={state.text}
            onChange={(e) => state.setText(e.target.value)}
            onKeyDown={(e) => {
              if (isQuickCaptureSubmitKey(e)) {
                e.preventDefault();
                void state.submit();
              }
            }}
            placeholder={state.mode === 'dispatch_acp' ? qc.dispatchPlaceholder : qc.notePlaceholder}
            disabled={state.submitting}
            rows={2}
          />

          {hasContextStrip && (
            <div className="qc-context-strip" data-testid="qc-context-strip">
              {state.clipboardText && (
                <label
                  className={`qc-clip-card ${state.includeClipboardText ? '' : 'is-excluded'}`}
                  data-testid="qc-clipboard-text-preview"
                >
                  <input
                    type="checkbox"
                    data-testid="qc-include-clipboard-text"
                    aria-label={qc.clipboardTextIncludeAria}
                    checked={state.includeClipboardText}
                    onChange={(e) => state.setIncludeClipboardText(e.target.checked)}
                  />
                  <span className="qc-clip-text-body">
                    <span className="qc-clip-label">{qc.clipboardTextLabel}</span>
                    <span className="qc-clip-snippet">
                      {truncateClipboardSnippet(state.clipboardText)}
                    </span>
                  </span>
                </label>
              )}

              {state.attachments.map((item) => (
                <div
                  key={item.id}
                  className={`qc-att-chip ${item.included ? '' : 'is-excluded'}`}
                  data-testid="qc-attachment-preview"
                >
                  <input
                    type="checkbox"
                    data-testid="qc-attachment-include"
                    aria-label={`${qc.clipboardImageIncludeAria} ${item.attachment.name}`}
                    checked={item.included}
                    onChange={() => state.toggleAttachmentIncluded(item.id)}
                  />
                  {item.previewDataUrl ? (
                    <img
                      className="qc-att-thumb"
                      src={item.previewDataUrl}
                      alt={item.attachment.name}
                    />
                  ) : null}
                  <div className="qc-att-meta">
                    <span className="qc-att-name" title={item.attachment.name}>
                      {item.attachment.name}
                    </span>
                    <span className="qc-att-kind">{qc.clipboardImageLabel}</span>
                  </div>
                  <button
                    type="button"
                    className="qc-att-remove"
                    data-testid="qc-attachment-remove"
                    aria-label={`${qc.removeAttachmentAria} ${item.attachment.name}`}
                    onClick={() => state.removeAttachment(item.id)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {state.banner && (
            <div
              className={`qc-banner ${state.banner.kind === 'error' ? 'is-error' : 'is-success'}`}
              data-testid={
                state.banner.kind === 'error' ? 'qc-error-banner' : 'qc-success-banner'
              }
              role={state.banner.kind === 'error' ? 'alert' : 'status'}
              title={isDevMode && state.banner.rawDetails ? state.banner.rawDetails : undefined}
            >
              {isDevMode && state.banner.rawDetails
                ? `${state.banner.message} (${state.banner.rawDetails})`
                : state.banner.message}
            </div>
          )}
        </div>

        <div className="qc-footer">
          <div className="qc-selectors">
            <label className="qc-field">
              <span className="qc-field-label">{qc.canvasLabel}</span>
              <select
                className="qc-select"
                data-testid="qc-canvas-select"
                aria-label={qc.canvasAria}
                value={state.canvasId}
                onChange={(e) => state.setCanvasId(e.target.value)}
                disabled={state.submitting}
              >
                {state.canvases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {resolveCanvasDisplayName(c, resolvedLocale)}
                  </option>
                ))}
              </select>
            </label>

            {state.mode === 'dispatch_acp' && (
              <>
                <label className="qc-field">
                  <span className="qc-field-label">{qc.engineLabel}</span>
                  <select
                    className="qc-select"
                    data-testid="qc-engine-select"
                    aria-label={qc.engineAria}
                    value={state.engine}
                    onChange={(e) => state.setEngine(e.target.value)}
                    disabled={state.submitting}
                  >
                    {state.agents.length === 0 ? (
                      <option value={state.engine}>{state.engine}</option>
                    ) : (
                      state.agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.label}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="qc-field">
                  <span className="qc-field-label">{qc.cwdLabel}</span>
                  <input
                    type="text"
                    className="qc-cwd-input"
                    data-testid="qc-cwd-input"
                    list="qc-recent-cwds"
                    aria-label={qc.cwdAria}
                    placeholder={qc.cwdPlaceholder}
                    value={state.cwd}
                    onChange={(e) => state.setCwd(e.target.value)}
                    disabled={state.submitting}
                  />
                  <datalist id="qc-recent-cwds">
                    {state.recentCwds.map((dir) => (
                      <option key={dir} value={dir} />
                    ))}
                  </datalist>
                </label>
              </>
            )}
          </div>

          <div className="qc-footer-right">
            {state.mode === 'canvas_note' && (
              <span className="qc-privacy-note">{qc.privacyHint}</span>
            )}
            <button
              type="button"
              className="qc-submit-btn"
              data-testid="qc-submit-btn"
              disabled={state.submitting || !state.canSubmit}
              onClick={() => void state.submit()}
            >
              <span>
                {state.submitting
                  ? qc.submitting
                  : state.mode === 'dispatch_acp'
                    ? qc.submitDispatch
                    : qc.submitNote}
              </span>
              <span className="qc-submit-kbd" aria-hidden="true">↵</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
