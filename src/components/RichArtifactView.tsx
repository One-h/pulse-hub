import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { WidgetPermissions } from '../generated/protocol';
import { useRichArtifactReplay } from '../hooks/useRichArtifactReplay';
import { useRichVideoExport } from '../hooks/useRichVideoExport';
import { RichReplayBar } from './RichReplayBar';
import {
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  type SketchBlock,
  type SketchStyle,
} from './schemaBlocks';
import { SchemaCard } from './SchemaCard';
import '../styles/rich-replay.css';

export interface RichArtifactViewProps {
  widgetId: string;
  artifactId: string;
  artifactVersion: number;
  title: string;
  widgetState: Record<string, unknown>;
  permissions?: WidgetPermissions;
  mode: 'card' | 'focus';
  windowHidden: boolean;
  onStateChange?: (nextState: Record<string, unknown>) => void;
}

export const RichArtifactView: React.FC<RichArtifactViewProps> = ({
  widgetId,
  artifactId,
  artifactVersion,
  title,
  widgetState,
  permissions,
  mode,
  windowHidden,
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
    () => resolveRichSurfaceMode(replay.displayedState),
    [replay.displayedState],
  );
  const derivedInkStyle = useMemo(
    () => resolveRichInkStyle(replay.displayedState),
    [replay.displayedState],
  );
  const [inkStyle, setInkStyle] = useState<SketchStyle>(derivedInkStyle);

  useEffect(() => {
    setInkStyle(derivedInkStyle);
  }, [derivedInkStyle]);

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
    (sketchBlock: SketchBlock, style: SketchStyle) => {
      void startExport({ sketchBlock, sketchStyle: style });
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
      <div className="rich-artifact-card-body">
        <SchemaCard
          key={widgetId}
          title={title}
          state={replay.displayedState}
          permissions={permissions}
          replayMotion={replay.replayMotion}
          inkStyle={surfaceMode === 'whiteboard' ? inkStyle : undefined}
          onInkStyleChange={setInkStyle}
          onExportSketchVideo={handleExportSketchVideo}
          isExportingVideo={exportState.phase === 'exporting'}
          onStateChange={replay.isHistorical ? undefined : onStateChange}
        />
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
