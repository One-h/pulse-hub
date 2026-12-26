import React, { useEffect, useRef, useState } from 'react';
import type { GraphForkRequestPayload } from '../graph/model/artifactGraph';
import {
  HtmlSandboxCard,
  SchemaCard,
  useWidgetState,
  widgetHelpers,
  widgetStores,
  type ActionAdoptSignal,
  type ActionExecutionOutcome,
} from '@features/widgets';
import type { WidgetBundle } from '@contracts';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { resolveWidgetActions, resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';
import { ArtifactGraphCard } from '../graph/components/ArtifactGraphCard';
import { RichArtifactView } from '../rich/components/RichArtifactView';
import { ArtifactSeriesTrendPanel } from '../series/components/ArtifactSeriesTrendPanel';
import {
  useArtifactSeriesCount,
  useArtifactViewMode,
} from '../series/hooks/useArtifactSeries';
import { resolveArtifactSeriesKey } from '../series/model/artifactSeries';
import { ArtifactInlineCommentSurface } from '../inline-comment/components/ArtifactInlineCommentSurface';
import type { ArtifactInlineCommentSubmitHandler } from '../inline-comment/model/artifactInlineComment';
import type { ParentCardResolution } from '../model/sessionPort';
import './artifact-card.css';

export interface ArtifactPreviewBodyProps {
  bundle: WidgetBundle;
  widgetState?: Record<string, unknown>;
  sourceInfo?: ParentCardResolution | null;
  isHistoricalVersionPreview?: boolean;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  lastActionOutcome: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  /** Render variant: `'focus'` for standalone `ArtifactFocusModal`, `'split'` for ACP Focus side/tab pane. */
  variant?: 'focus' | 'split';
  /** Optional override for body `data-testid` (defaults to `'artifact-focus-body'`). */
  bodyTestId?: string;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenSettings?: () => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
}

/**
 * Shared artifact body renderer used by both `ArtifactFocusModal` and `AcpFocusModal`'s
 * linked-artifact split/tab preview pane. Supports HTML sandboxes (with live ResizeObserver),
 * Living Graphs (zoom/detail/replay/fork), and SchemaCard (Rich reports, tables, tabs,
 * Markdown docs, and PR checklists) with per-widget store subscription for live updates.
 */
export const ArtifactPreviewBody: React.FC<ArtifactPreviewBodyProps> = ({
  bundle,
  widgetState: widgetStateProp,
  sourceInfo = null,
  isHistoricalVersionPreview = false,
  tokens,
  windowHidden,
  lowPower,
  lastActionOutcome,
  lastAdoptedAiAction = null,
  developerMode,
  variant = 'focus',
  bodyTestId = 'artifact-focus-body',
  onRequestGraphFork,
  onSubmitInlineComment,
  onOpenSettings,
  onUpdateWidgetState,
  onSandboxStateUpdate,
  onTriggerActionById,
}) => {
  const { resolvedLocale } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const manifest = bundle.package.manifest;
  const artifact = manifest.artifact;
  const widgetId = manifest.id;
  const seriesKey = artifact ? resolveArtifactSeriesKey(artifact) : null;
  const seriesCount = useArtifactSeriesCount(seriesKey);
  const [viewMode] = useArtifactViewMode(widgetId);

  const subscribedWidgetState = useWidgetState(
    widgetStateProp === undefined ? widgetId : null,
  );
  const widgetState =
    widgetStateProp ??
    subscribedWidgetState ??
    (bundle.state?.state !== undefined ? toPlainRecord(bundle.state.state) : widgetStores.EMPTY_WIDGET_STATE);

  const isHtmlRenderer = manifest.renderer === 'html-sandbox';
  const htmlStageRef = useRef<HTMLDivElement | null>(null);
  const [htmlStageSize, setHtmlStageSize] = useState<{ width: number; height: number }>(() =>
    variant === 'split' ? { width: 560, height: 560 } : { width: 960, height: 600 },
  );

  useEffect(() => {
    if (!isHtmlRenderer) return;
    const el = htmlStageRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 160 && rect.height >= 160) {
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
  }, [isHtmlRenderer, widgetId, variant]);

  if (!artifact) return null;

  const title = resolveWidgetName(manifest, resolvedLocale);
  const localizedActions = resolveWidgetActions(manifest, resolvedLocale);
  const sandboxSuffix = variant === 'split' ? '::acp-split' : '::focus';
  const allowAiRead = bundle.allowAiRead ?? manifest.allowAiRead ?? true;
  const artifactVersion = artifact.version ?? 1;

  return (
    <div
      className={`artifact-focus-body ${
        variant === 'split' ? 'artifact-focus-body--split' : ''
      } ${
        isHtmlRenderer
          ? 'artifact-focus-body--html'
          : artifact.kind === 'graph'
            ? 'artifact-focus-body--graph'
            : artifact.kind === 'rich'
              ? 'artifact-focus-body--rich'
              : ''
      }`}
      data-testid={bodyTestId}
      data-artifact-kind={artifact.kind}
      data-artifact-widget-id={widgetId}
    >
      {seriesCount >= 2 && viewMode === 'trend' ? (
        <ArtifactSeriesTrendPanel
          artifactId={artifact.artifactId}
          seriesKey={artifact.seriesKey ?? null}
          artifactVersion={artifact.version ?? 1}
          mode="focus"
        />
      ) : isHtmlRenderer ? (
        <div ref={htmlStageRef} className="artifact-focus-html-stage">
          <HtmlSandboxCard
            key={`${widgetId}${sandboxSuffix}`}
            widgetId={`${widgetId}${sandboxSuffix}`}
            title={title}
            html={widgetHelpers.resolvePackageHtml(bundle.package)}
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
            onStateUpdate={(_previewId, nextState, merge) =>
              onSandboxStateUpdate(widgetId, nextState, merge)
            }
            onTriggerActionById={(_previewId, actionId, payload) =>
              onTriggerActionById(widgetId, actionId, payload)
            }
          />
        </div>
      ) : artifact.kind === 'graph' ? (
        <ArtifactGraphCard
          key={widgetId}
          widgetId={widgetId}
          artifactId={artifact.artifactId}
          artifactVersion={artifactVersion}
          title={title}
          sourceSessionId={artifact.sourceSessionId ?? null}
          sourceInfo={sourceInfo}
          allowAiRead={allowAiRead}
          widgetState={widgetState}
          permissions={manifest.permissions}
          mode="focus"
          windowHidden={windowHidden}
          onRequestFork={onRequestGraphFork}
          onSubmitInlineComment={isHistoricalVersionPreview ? undefined : onSubmitInlineComment}
          onOpenSettings={onOpenSettings}
        />
      ) : artifact.kind === 'rich' ? (
        <RichArtifactView
          key={widgetId}
          widgetId={widgetId}
          artifactId={artifact.artifactId}
          artifactVersion={artifactVersion}
          title={title}
          sourceSessionId={artifact.sourceSessionId ?? null}
          sourceInfo={sourceInfo}
          allowAiRead={allowAiRead}
          isHistoricalVersionPreview={isHistoricalVersionPreview}
          widgetState={widgetState}
          permissions={manifest.permissions}
          mode="focus"
          windowHidden={windowHidden}
          onSubmitInlineComment={isHistoricalVersionPreview ? undefined : onSubmitInlineComment}
          onOpenSettings={onOpenSettings}
          onStateChange={
            !isHistoricalVersionPreview && onUpdateWidgetState
              ? (nextState) => onUpdateWidgetState(widgetId, nextState)
              : undefined
          }
        />
      ) : (
        <div
          className={`artifact-focus-reader ${
            variant === 'split' ? 'artifact-focus-reader--split' : ''
          }`}
        >
          <ArtifactInlineCommentSurface
            widgetId={widgetId}
            artifactId={artifact.artifactId}
            artifactTitle={title}
            artifactKind={artifact.kind}
            version={artifactVersion}
            sourceSessionId={artifact.sourceSessionId ?? null}
            sourceInfo={sourceInfo}
            allowAiRead={allowAiRead}
            enabled={Boolean(onSubmitInlineComment) && !isHistoricalVersionPreview}
            enableTextSelection
            enableBlockComments={artifact.kind === 'pr'}
            onSubmitInlineComment={onSubmitInlineComment}
            onOpenSettings={onOpenSettings}
          >
            {({ onRequestBlockComment, blockCommentLabel }) => (
              <SchemaCard
                key={widgetId}
                title={title}
                state={widgetState}
                permissions={manifest.permissions}
                onRequestBlockComment={onRequestBlockComment}
                blockCommentLabel={blockCommentLabel}
                onStateChange={
                  !isHistoricalVersionPreview && onUpdateWidgetState
                    ? (nextState) => onUpdateWidgetState(widgetId, nextState)
                    : undefined
                }
              />
            )}
          </ArtifactInlineCommentSurface>
        </div>
      )}
    </div>
  );
};
