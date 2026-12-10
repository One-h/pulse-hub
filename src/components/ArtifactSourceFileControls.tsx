import React from 'react';
import {
  extractSourceFilename,
  isFileBackedArtifactKind,
  resolveArtifactExportExtension,
  type ArtifactSourceUiState,
} from '../canvas-runtime/artifactSourceFiles';
import type { WidgetArtifactMeta } from '../generated/protocol';
import { useI18n } from '../i18n';
import '../styles/artifact-source-file.css';

export interface ArtifactSourceFileControlsProps {
  widgetId: string;
  title: string;
  artifact: WidgetArtifactMeta;
  sourceState?: ArtifactSourceUiState | null;
  variant?: 'card' | 'focus';
  developerMode?: boolean;
  onReloadSource?: (widgetId: string) => void;
  onRevealSourceFile?: (widgetId: string) => void;
  onExportFile?: (widgetId: string) => void;
}

export const ArtifactSourceFileControls: React.FC<ArtifactSourceFileControlsProps> = ({
  widgetId,
  title,
  artifact,
  sourceState = null,
  variant = 'card',
  developerMode = false,
  onReloadSource,
  onRevealSourceFile,
  onExportFile,
}) => {
  const { t } = useI18n();
  const sf = t.artifactCard.sourceFile;

  if (!isFileBackedArtifactKind(artifact.kind)) {
    return null;
  }

  const rawSourcePath = artifact.sourcePath?.trim() || null;
  const filename = extractSourceFilename(rawSourcePath);
  const isMissing = sourceState?.status === 'missing';
  const isBusy = Boolean(sourceState?.busy);
  const exportExt = resolveArtifactExportExtension(artifact.kind, rawSourcePath);
  const isFocus = variant === 'focus';

  const pillTooltip = rawSourcePath
    ? isMissing
      ? sf.missingTooltip(rawSourcePath)
      : sf.fileTooltip(rawSourcePath)
    : undefined;

  return (
    <div
      className={`artifact-file-controls ${isFocus ? 'artifact-file-controls--focus' : ''}`}
      data-testid={isFocus ? 'artifact-focus-file-controls' : 'artifact-source-file-controls'}
      data-source-status={sourceState?.status ?? 'synced'}
      data-developer-mode={developerMode ? 'true' : 'false'}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {filename && (
        <button
          type="button"
          className={`artifact-file-pill ${isMissing ? 'is-missing' : ''}`}
          data-testid={isFocus ? 'artifact-focus-source-file-pill' : 'artifact-source-file-pill'}
          data-source-missing={isMissing ? 'true' : 'false'}
          title={pillTooltip}
          aria-label={isMissing ? sf.missingBanner : sf.revealBtnAria(filename)}
          disabled={isMissing || !onRevealSourceFile}
          onClick={() => onRevealSourceFile?.(widgetId)}
        >
          <span className="artifact-file-pill-name">{filename}</span>
          {isMissing && <span className="artifact-file-pill-status">· {sf.missingBadge}</span>}
        </button>
      )}

      {rawSourcePath && onRevealSourceFile && (
        <button
          type="button"
          className={`artifact-file-btn ${isFocus ? '' : 'artifact-file-btn--icon'}`}
          data-testid={isFocus ? 'artifact-focus-source-reveal-btn' : 'artifact-source-reveal-btn'}
          title={isMissing ? sf.missingBanner : sf.revealBtnTitle}
          aria-label={sf.revealBtnAria(filename ?? title)}
          disabled={isMissing}
          onClick={() => onRevealSourceFile(widgetId)}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2 4.25C2 3.56 2.56 3 3.25 3H6.4l1.25 1.5h5.1c.69 0 1.25.56 1.25 1.25v6c0 .69-.56 1.25-1.25 1.25H3.25C2.56 13 2 12.44 2 11.75V4.25Z"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinejoin="round"
            />
          </svg>
          {isFocus && <span>{sf.revealBtnLabel}</span>}
        </button>
      )}

      {rawSourcePath && onReloadSource && (
        <button
          type="button"
          className={`artifact-file-btn ${isFocus ? '' : 'artifact-file-btn--icon'}`}
          data-testid={isFocus ? 'artifact-focus-source-reload-btn' : 'artifact-source-reload-btn'}
          title={sf.reloadBtnTitle}
          aria-label={sf.reloadBtnAria(filename ?? title)}
          disabled={isBusy}
          onClick={() => onReloadSource(widgetId)}
        >
          <span aria-hidden="true">↻</span>
          {isFocus && <span>{sf.reloadBtnLabel}</span>}
        </button>
      )}

      {onExportFile && (
        <button
          type="button"
          className="artifact-file-btn"
          data-testid={isFocus ? 'artifact-focus-source-export-btn' : 'artifact-source-export-btn'}
          title={sf.exportBtnTitle(exportExt)}
          aria-label={sf.exportBtnAria(title, exportExt)}
          onClick={() => onExportFile(widgetId)}
        >
          <span>{sf.exportBtnLabel(exportExt)}</span>
        </button>
      )}
    </div>
  );
};

export interface ArtifactSourceMissingBannerProps {
  sourcePath?: string | null;
  variant?: 'card' | 'focus';
}

export const ArtifactSourceMissingBanner: React.FC<ArtifactSourceMissingBannerProps> = ({
  sourcePath,
  variant = 'card',
}) => {
  const { t } = useI18n();
  const sf = t.artifactCard.sourceFile;
  const cleanPath = sourcePath?.trim();
  const tooltip = cleanPath ? sf.missingTooltip(cleanPath) : sf.missingBanner;

  return (
    <div
      className={`artifact-source-missing-banner ${
        variant === 'focus' ? 'artifact-source-missing-banner--focus' : ''
      }`}
      data-testid={
        variant === 'focus'
          ? 'artifact-focus-source-missing-banner'
          : 'artifact-source-missing-banner'
      }
      role="status"
      title={tooltip}
    >
      <span aria-hidden="true">⚠</span>
      <span className="artifact-source-missing-banner-text">{sf.missingBanner}</span>
    </div>
  );
};
