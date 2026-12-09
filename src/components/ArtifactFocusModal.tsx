import React, { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../canvas-runtime/acpSessionTimeline';
import {
  extractArtifactCopyText,
  formatArtifactLiveStatusLabel,
  formatArtifactSourceCopy,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
  isArchivedArtifact,
  isSafeArtifactUrl,
} from '../canvas-runtime/artifactDeliverables';
import type { ParentCardResolution } from '../canvas-runtime/acpLineage';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import { resolvePackageHtml } from '../canvas-runtime/HtmlSandboxProtocol';
import type {
  ActionExecutionOutcome,
  WidgetBundleDto,
} from '../generated/protocol';
import type { ActionAdoptSignal } from '../hooks/useCardAiActions';
import { resolveWidgetActions, resolveWidgetName, useI18n } from '../i18n';
import { useDeveloperMode } from '../theme/developerMode';
import type { DesignTokens } from '../theme/tokens';
import { EMPTY_WIDGET_STATE, useWidgetState } from '../state/widgetRuntimeStore';
import { ArtifactGraphCard } from './ArtifactGraphCard';
import { HtmlSandboxCard } from './HtmlSandboxCard';
import { SchemaCard } from './SchemaCard';
import '../styles/artifact-card.css';
import '../styles/archived-artifacts.css';

export interface ArtifactFocusModalProps {
  bundle: WidgetBundleDto | null;
  widgetState?: Record<string, unknown>;
  sourceInfo?: ParentCardResolution | null;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  lastActionOutcome: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  liveBusy?: boolean;
  onRequestActivateLive?: (widgetId: string) => void;
  onPauseLive?: (widgetId: string) => void;
  onRefreshLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void | Promise<unknown>;
  onRestoreArtifact?: (widgetId: string) => void | Promise<unknown>;
  onClose: () => void;
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
}

const COPY_FEEDBACK_MS = 1800;

export const ArtifactFocusModal: React.FC<ArtifactFocusModalProps> = ({
  bundle,
  widgetState: widgetStateProp,
  sourceInfo = null,
  tokens,
  windowHidden,
  lowPower,
  lastActionOutcome,
  lastAdoptedAiAction = null,
  developerMode,
  liveBusy = false,
  onRequestActivateLive,
  onPauseLive,
  onRefreshLive,
  onPromoteArtifact,
  onArchiveArtifact,
  onRestoreArtifact,
  onClose,
  onFocusSourceSession,
  onRequestGraphFork,
  onUpdateWidgetState,
  onSandboxStateUpdate,
  onTriggerActionById,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const ac = t.artifactCard;
  const subscribedWidgetState = useWidgetState(
    widgetStateProp === undefined ? bundle?.package.manifest.id ?? null : null,
  );
  const widgetState =
    widgetStateProp ?? subscribedWidgetState ?? bundle?.state?.state ?? EMPTY_WIDGET_STATE;

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const htmlStageRef = useRef<HTMLDivElement | null>(null);
  const [htmlStageSize, setHtmlStageSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 600,
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [bundle?.package.manifest.id, bundle?.package.manifest.artifact?.version]);

  useEffect(() => {
    if (!bundle) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-schema-media-lightbox="open"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [bundle, onClose]);

  const isHtmlRenderer = bundle?.package.manifest.renderer === 'html-sandbox';

  useEffect(() => {
    if (!bundle || !isHtmlRenderer) return;
    const el = htmlStageRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 200 && rect.height >= 200) {
        const nextW = Math.round(rect.width);
        const nextH = Math.round(rect.height);
        setHtmlStageSize((prev) =>
          prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
        );
      }
    };
    measure();

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [bundle, isHtmlRenderer]);

  const artifact = bundle?.package.manifest.artifact ?? null;
  if (!bundle || !artifact) return null;

  const manifest = bundle.package.manifest;
  const widgetId = manifest.id;
  const title = resolveWidgetName(manifest, resolvedLocale);
  const kindLabel = getArtifactKindBadgeLabel(artifact.kind, resolvedLocale);
  const versionLabel = ac.versionBadge(artifact.version);
  const safeSourceUrl = isSafeArtifactUrl(artifact.sourceUrl);
  const sourceCopy = sourceInfo ? formatArtifactSourceCopy(sourceInfo, resolvedLocale) : null;
  const localizedActions = resolveWidgetActions(manifest, resolvedLocale);
  const liveStatus = getArtifactLiveStatus(artifact);
  const hasLiveProposal = hasArtifactLiveProposal(artifact);
  const liveLabel =
    liveStatus === 'active' ? formatArtifactLiveStatusLabel(manifest, resolvedLocale) : null;
  const hasPullSources = (manifest.sources?.length ?? 0) > 0;
  const archived = isArchivedArtifact(bundle);

  const handleCopy = async () => {
    const content = extractArtifactCopyText(bundle, widgetState);
    if (!content) return;
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, COPY_FEEDBACK_MS);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="artifact-focus-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-card artifact-focus-modal"
        role="dialog"
        aria-modal="true"
        aria-label={ac.focusModalAria(title)}
        data-testid="artifact-focus-modal"
        data-artifact-kind={artifact.kind}
        data-artifact-version={artifact.version}
      >
        <div className="artifact-focus-header">
          <div className="artifact-focus-title-group">
            <span
              className="artifact-kind-badge"
              data-artifact-badge-kind={artifact.kind}
              data-testid="artifact-focus-kind-badge"
            >
              {kindLabel}
            </span>
            <span className="artifact-version-pill" data-testid="artifact-focus-version-pill">
              {versionLabel}
            </span>
            {archived && (
              <span
                className="artifact-archived-status-pill"
                data-testid="artifact-focus-archived-badge"
              >
                {ac.archivedBadgeLabel}
              </span>
            )}
            <h2 className="artifact-focus-title" title={title}>
              {title}
            </h2>
            {isDevMode && (
              <code
                className="artifact-focus-dev-meta"
                data-testid="artifact-focus-dev-meta"
                title={artifact.sourcePath ?? widgetId}
              >
                {artifact.artifactId} · {manifest.renderer}
              </code>
            )}
          </div>

          <div className="artifact-focus-actions">
            <button
              type="button"
              className={`ghost-btn artifact-focus-action-btn ${copied ? 'is-copied' : ''}`}
              data-testid="artifact-focus-copy-btn"
              data-copied={copied ? 'true' : 'false'}
              title={ac.copyBtnTitle}
              aria-label={ac.copyBtnAria(title)}
              onClick={() => void handleCopy()}
            >
              <span>{copied ? `✓ ${ac.copiedBtnLabel}` : ac.copyBtnLabel}</span>
            </button>

            {safeSourceUrl && (
              <a
                className="ghost-btn artifact-focus-action-btn"
                data-testid="artifact-focus-open-url-btn"
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={ac.openLinkBtnTitle}
                aria-label={ac.openLinkBtnAria(title)}
              >
                <span>{ac.openLinkBtnLabel} ↗</span>
              </a>
            )}

            {archived && onRestoreArtifact && (
              <button
                type="button"
                className="primary-btn artifact-focus-action-btn"
                data-testid="artifact-focus-restore-btn"
                onClick={() => {
                  void Promise.resolve(onRestoreArtifact(widgetId)).then(() => onClose());
                }}
              >
                <span>{ac.restoreToCanvasBtn}</span>
              </button>
            )}

            {!archived && onArchiveArtifact && (
              <button
                type="button"
                className="ghost-btn artifact-focus-action-btn"
                data-testid="artifact-focus-archive-btn"
                title={ac.archiveBtnTitle}
                onClick={() => {
                  void Promise.resolve(onArchiveArtifact(widgetId)).then(() => onClose());
                }}
              >
                <span>{ac.archiveBtnLabel}</span>
              </button>
            )}

            <button
              type="button"
              className="ghost-btn"
              data-testid="artifact-focus-close-btn"
              onClick={onClose}
            >
              {ac.exitFocusBtn}
            </button>
          </div>
        </div>

        {(sourceCopy || hasLiveProposal || liveStatus === 'active') && (
          <div className="artifact-focus-lineage-row" data-testid="artifact-focus-lineage-row">
            {sourceCopy && sourceInfo ? (
              sourceInfo.clickable && onFocusSourceSession ? (
                <button
                  type="button"
                  className="artifact-source-link artifact-source-link--clickable"
                  data-testid="artifact-focus-source-link"
                  data-source-status={sourceInfo.status}
                  title={sourceCopy.tooltip}
                  onClick={() => {
                    onClose();
                    onFocusSourceSession(sourceInfo);
                  }}
                >
                  {sourceCopy.label}
                </button>
              ) : (
                <span
                  className={`artifact-source-link ${
                    sourceInfo.status === 'missing'
                      ? 'artifact-source-link--orphan'
                      : 'artifact-source-link--muted'
                  }`}
                  data-testid="artifact-focus-source-link"
                  data-source-status={sourceInfo.status}
                  title={sourceCopy.tooltip}
                >
                  {sourceCopy.label}
                </span>
              )
            ) : (
              <span />
            )}

            {!archived && hasLiveProposal && liveStatus !== 'active' && onRequestActivateLive && (
              <div className="artifact-live-controls">
                <button
                  type="button"
                  className="artifact-live-btn artifact-live-btn--enable"
                  data-testid="artifact-focus-live-enable-btn"
                  disabled={liveBusy}
                  onClick={() => onRequestActivateLive(widgetId)}
                >
                  <span className="artifact-live-spark" aria-hidden="true">
                    ●
                  </span>
                  <span>
                    {liveStatus === 'pending_approval'
                      ? ac.live.enableBtn
                      : ac.live.resumeBtn}
                  </span>
                </button>
              </div>
            )}

            {liveStatus === 'active' && (
              <div className="artifact-live-controls">
                <span className="artifact-live-status-chip" data-testid="artifact-focus-live-chip">
                  <span className="artifact-live-dot" aria-hidden="true" />
                  <span>{liveLabel}</span>
                </span>
                {hasPullSources && onRefreshLive && (
                  <button
                    type="button"
                    className="artifact-live-btn artifact-live-btn--icon"
                    data-testid="artifact-focus-live-refresh-btn"
                    disabled={liveBusy}
                    title={ac.live.refreshBtnTitle}
                    aria-label={ac.live.refreshBtnAria(title)}
                    onClick={() => onRefreshLive(widgetId)}
                  >
                    ↻
                  </button>
                )}
                {onPauseLive && (
                  <button
                    type="button"
                    className="artifact-live-btn"
                    data-testid="artifact-focus-live-pause-btn"
                    disabled={liveBusy}
                    title={ac.live.pauseBtnTitle}
                    onClick={() => onPauseLive(widgetId)}
                  >
                    {ac.live.pauseBtn}
                  </button>
                )}
                {onPromoteArtifact && (
                  <button
                    type="button"
                    className="artifact-live-btn artifact-live-btn--promote"
                    data-testid="artifact-focus-live-promote-btn"
                    disabled={liveBusy}
                    title={ac.live.promoteBtnTitle}
                    onClick={() => {
                      onPromoteArtifact(widgetId);
                      onClose();
                    }}
                  >
                    {ac.live.promoteBtn}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div
          className={`artifact-focus-body ${isHtmlRenderer ? 'artifact-focus-body--html' : artifact.kind === 'graph' ? 'artifact-focus-body--graph' : ''}`}
          data-testid="artifact-focus-body"
        >
          {isHtmlRenderer ? (
            <div ref={htmlStageRef} className="artifact-focus-html-stage">
              <HtmlSandboxCard
                widgetId={`${widgetId}::focus`}
                title={title}
                html={resolvePackageHtml(bundle.package)}
                width={htmlStageSize.width}
                height={htmlStageSize.height}
                state={widgetState}
                tokens={tokens}
                locale={resolvedLocale}
                actions={localizedActions}
                windowHidden={windowHidden}
                lowPower={lowPower}
                lastActionOutcome={lastActionOutcome}
                lastAdoptedAiAction={lastAdoptedAiAction}
                developerMode={isDevMode}
                onStateUpdate={(_focusId, nextState, merge) =>
                  onSandboxStateUpdate(widgetId, nextState, merge)
                }
                onTriggerActionById={(_focusId, actionId, payload) =>
                  onTriggerActionById(widgetId, actionId, payload)
                }
              />
            </div>
          ) : artifact.kind === 'graph' ? (
            <ArtifactGraphCard
              widgetId={widgetId}
              artifactId={artifact.artifactId}
              title={title}
              sourceSessionId={artifact.sourceSessionId ?? null}
              widgetState={widgetState}
              permissions={manifest.permissions}
              mode="focus"
              windowHidden={windowHidden}
              onRequestFork={onRequestGraphFork}
            />
          ) : (
            <div className="artifact-focus-reader">
              <SchemaCard
                title={title}
                state={widgetState}
                permissions={manifest.permissions}
                onStateChange={
                  onUpdateWidgetState
                    ? (nextState) => onUpdateWidgetState(widgetId, nextState)
                    : undefined
                }
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
