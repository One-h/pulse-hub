import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  RichFlowBlock,
  RichSketchBlock,
  RichSketchStyle,
  WidgetPermissions,
} from '@contracts';
import { useRichArtifactReplay } from '../hooks/useRichArtifactReplay';
import { useRichVideoExport } from '../../video-export/hooks/useRichVideoExport';
import { RichReplayBar } from './RichReplayBar';
import { SchemaCard, widgetSchemaHelpers } from '@features/widgets';
import { ArtifactInlineCommentSurface } from '../../inline-comment/components/ArtifactInlineCommentSurface';
import type { ArtifactInlineCommentSubmitHandler } from '../../inline-comment/model/artifactInlineComment';
import type { ParentCardResolution } from '../../model/sessionPort';
import './rich-replay.css';

export interface RichArtifactViewProps {
  widgetId: string;
  artifactId: string;
  artifactVersion: number;
  title: string;
  sourceSessionId?: string | null;
  sourceInfo?: ParentCardResolution | null;
  allowAiRead?: boolean;
  isHistoricalVersionPreview?: boolean;
  widgetState: Record<string, unknown>;
  permissions?: WidgetPermissions;
  mode: 'card' | 'focus';
  windowHidden: boolean;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenSettings?: () => void;
  onStateChange?: (nextState: Record<string, unknown>) => void;
}

export const RichArtifactView: React.FC<RichArtifactViewProps> = ({
  widgetId,
  artifactId,
  artifactVersion,
  title,
  sourceSessionId = null,
  sourceInfo = null,
  allowAiRead = true,
  isHistoricalVersionPreview = false,
  widgetState,
  permissions,
  mode,
  windowHidden,
  onSubmitInlineComment,
  onOpenSettings,
  onStateChange,
}) => {
  const [expanded, setExpanded] = useState<boolean>(mode === 'focus');

  useEffect(() => {
    setExpanded(mode === 'focus');
  }, [mode]);

  const replay = useRichArtifactReplay({
    artifactId,
    artifactVersion,
    widgetState,
    windowHidden,
  });

  const surfaceMode = useMemo(
    () => widgetSchemaHelpers.resolveRichSurfaceMode(replay.displayedState),
    [replay.displayedState],
  );
  const derivedInkStyle = useMemo(
    () => widgetSchemaHelpers.resolveRichInkStyle(replay.displayedState),
    [replay.displayedState],
  );
  const [inkStyle, setInkStyle] = useState<RichSketchStyle>(derivedInkStyle);

  useEffect(() => {
    setInkStyle(derivedInkStyle);
  }, [derivedInkStyle]);

  const cardBodyRef = useRef<HTMLDivElement | null>(null);
  const preservedScrollTopRef = useRef<number>(0);

  const resolveScrollContainer = useCallback((): HTMLElement | null => {
    const bodyEl = cardBodyRef.current;
    if (!bodyEl) return null;
    if (mode === 'focus') return bodyEl;
    return bodyEl.querySelector<HTMLElement>('.schema-card-body');
  }, [mode]);

  useEffect(() => {
    preservedScrollTopRef.current = 0;
  }, [artifactId]);

  useEffect(() => {
    const host = cardBodyRef.current;
    if (!host) return undefined;
    const handleScroll = (event: Event) => {
      const scrollEl = resolveScrollContainer();
      if (scrollEl && event.target === scrollEl) {
        preservedScrollTopRef.current = scrollEl.scrollTop;
      }
    };
    host.addEventListener('scroll', handleScroll, true);
    return () => host.removeEventListener('scroll', handleScroll, true);
  }, [resolveScrollContainer]);

  useLayoutEffect(() => {
    const scrollEl = resolveScrollContainer();
    if (!scrollEl) return;
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    if (maxTop <= 0) {
      preservedScrollTopRef.current = 0;
      return;
    }
    const targetTop = Math.min(preservedScrollTopRef.current, maxTop);
    if (Math.abs(scrollEl.scrollTop - targetTop) > 1) {
      scrollEl.scrollTop = targetTop;
    }
  }, [replay.displayedState, title, mode, resolveScrollContainer]);

  const {
    exportState,
    startExport,
    cancelExport,
    revealSavedFile,
    dismissFeedback,
  } = useRichVideoExport({
    artifactId,
    widgetId,
    title,
    speed: replay.speed,
    widgetState,
    loadAllStepSnapshots: replay.loadAllStepSnapshots,
    onBeforeStart: replay.pause,
  });

  const handleExportSketchVideo = useCallback(
    (sketchBlock: RichSketchBlock, style: RichSketchStyle) => {
      void startExport({ sketchBlock, sketchStyle: style });
    },
    [startExport],
  );

  const handleExportFlowVideo = useCallback(
    (flowBlock: RichFlowBlock, style: RichSketchStyle) => {
      void startExport({ flowBlock, sketchStyle: style });
    },
    [startExport],
  );

  return (
    <div
      className={[
        'rich-artifact-root',
        `rich-artifact-root--${mode}`,
        surfaceMode === 'whiteboard' ? 'is-whiteboard-surface' : '',
        replay.motionDisabled ? 'is-motion-disabled' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="rich-artifact-view"
      data-rich-artifact-id={artifactId}
      data-rich-mode={mode}
      data-rich-surface={surfaceMode}
      data-rich-ink-style={surfaceMode === 'whiteboard' ? inkStyle : undefined}
      data-rich-step={replay.currentStepNumber}
      data-rich-total-steps={replay.totalSteps}
      data-rich-playing={replay.isPlaying ? 'true' : 'false'}
      data-rich-historical={replay.isHistorical ? 'true' : 'false'}
      data-rich-motion-disabled={replay.motionDisabled ? 'true' : 'false'}
      data-rich-export-state={exportState.phase}
    >
      <div ref={cardBodyRef} className="rich-artifact-card-body">
        <ArtifactInlineCommentSurface
          widgetId={widgetId}
          artifactId={artifactId}
          artifactTitle={title}
          artifactKind="rich"
          version={artifactVersion}
          sourceSessionId={sourceSessionId}
          sourceInfo={sourceInfo}
          allowAiRead={allowAiRead}
          enabled={Boolean(onSubmitInlineComment) && !replay.isHistorical && !isHistoricalVersionPreview}
          enableTextSelection
          enableBlockComments
          onSubmitInlineComment={onSubmitInlineComment}
          onOpenSettings={onOpenSettings}
        >
          {({ onRequestBlockComment, blockCommentLabel }) => (
            <SchemaCard
              key={widgetId}
              title={title}
              state={replay.displayedState}
              permissions={permissions}
              replayMotion={replay.replayMotion}
              inkStyle={surfaceMode === 'whiteboard' ? inkStyle : undefined}
              onInkStyleChange={setInkStyle}
              onExportSketchVideo={handleExportSketchVideo}
              onExportFlowVideo={handleExportFlowVideo}
              isExportingVideo={exportState.phase === 'exporting'}
              onRequestBlockComment={onRequestBlockComment}
              blockCommentLabel={blockCommentLabel}
              onStateChange={
                replay.isHistorical || isHistoricalVersionPreview ? undefined : onStateChange
              }
            />
          )}
        </ArtifactInlineCommentSurface>
      </div>

      <RichReplayBar
        mode={mode}
        totalSteps={replay.totalSteps}
        currentStepNumber={replay.currentStepNumber}
        activeStep={replay.activeStep}
        isHistorical={replay.isHistorical}
        isPlaying={replay.isPlaying}
        speed={replay.speed}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((v) => !v)}
        onTogglePlay={replay.togglePlay}
        onStepPrev={replay.stepPrev}
        onStepNext={replay.stepNext}
        onScrub={replay.scrubToStepNumber}
        onJumpToLatest={replay.jumpToLatest}
        onCycleSpeed={replay.cycleSpeed}
        exportState={exportState}
        onStartVideoExport={() => void startExport()}
        onCancelVideoExport={cancelExport}
        onRevealSavedVideo={() => void revealSavedFile()}
        onDismissExportFeedback={dismissFeedback}
      />
    </div>
  );
};
