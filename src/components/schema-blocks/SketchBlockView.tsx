import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { resolveGraphVideoPalette, triggerBrowserBlobDownload } from '../../canvas-runtime/graphVideoExport';
import {
  exportRichReplayVideo,
  planRichVideoKeyframes,
  synthesizeSketchVideoSnapshots,
} from '../../canvas-runtime/richVideoExport';
import { useI18n } from '@shared/i18n';
import type { RichReplayMotionSignal, RichSurfaceMode, SketchBlock, SketchStyle } from '../schemaBlocks';
import {
  buildSketchRenderScene,
  computeSketchDisplayLayout,
  computeSketchPngExportSize,
  normalizeSketchBlock,
  SKETCH_COLORS,
  type SketchRenderScene,
  type SketchZoomPreference,
} from './sketchLayout';
import '../../styles/schema-sketch.css';

export interface SketchBlockViewProps {
  block: SketchBlock;
  compact?: boolean;
  isolateInteractions?: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  surfaceMode?: RichSurfaceMode;
  inkStyleOverride?: SketchStyle;
  onExportVideo?: (block: SketchBlock, style: SketchStyle) => void;
  isExportingVideo?: boolean;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}

function sanitizeExportFilename(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function buildStandaloneSvgMarkup(
  svgEl: SVGSVGElement,
  scene: SketchRenderScene,
  scale: number,
): string {
  const computed = window.getComputedStyle(svgEl);
  const readVar = (name: string, fallback: string): string => {
    const val = computed.getPropertyValue(name).trim();
    return val || fallback;
  };

  const boardBg = readVar('--ph-sketch-board-bg', '#13151a');
  const boardDot = readVar('--ph-sketch-board-dot', 'rgba(255,255,255,0.08)');
  const textColor = readVar('--ph-sketch-text-color', 'rgba(226, 232, 240, 0.88)');
  const labelDefault = readVar('--ph-sketch-label-default', '#e2e8f0');
  const cardTint = readVar('--ph-sketch-card-tint', 'rgba(255, 255, 255, 0.03)');
  const badgeBg = readVar('--ph-sketch-badge-bg', 'rgba(19,21,26,0.92)');
  const fontSans = readVar(
    '--ph-font-sans',
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif",
  );

  const colorRules = SKETCH_COLORS.map((colorName) => {
    const ink = readVar(
      `--ph-sketch-ink-${colorName}`,
      colorName === 'default' ? 'rgba(203, 213, 225, 0.42)' : '#e5e7eb',
    );
    const fill = readVar(`--ph-sketch-fill-${colorName}`, 'rgba(226, 232, 240, 0.08)');
    const labelDecl =
      colorName === 'default' ? ` --ph-sketch-label-ink: ${labelDefault};` : '';
    return `.schema-sketch-shape--${colorName} { --ph-sketch-ink: ${ink};${labelDecl} --ph-sketch-fill: ${fill}; }`;
  }).join('\n');

  const inlineCss = `
    ${colorRules}
    .schema-sketch-dot { fill: ${boardDot}; }
    .schema-sketch-fill-path { fill: var(--ph-sketch-fill); stroke: none; }
    .schema-sketch-fill-path.is-card-tint { fill: ${cardTint}; }
    .schema-sketch-stroke-path { fill: none; stroke: var(--ph-sketch-ink); stroke-linecap: round; stroke-linejoin: round; }
    .schema-sketch-label { fill: var(--ph-sketch-label-ink, var(--ph-sketch-ink)); font-family: ${fontSans}; font-weight: 600; }
    .schema-sketch-text { fill: ${textColor}; font-family: ${fontSans}; font-weight: 500; }
    .schema-sketch-shape.is-text-only .schema-sketch-text { fill: var(--ph-sketch-label-ink, var(--ph-sketch-ink)); }
    .schema-sketch-badge-bg { fill: ${badgeBg}; stroke: var(--ph-sketch-ink); stroke-width: 1; }
    .schema-sketch-badge-text { fill: var(--ph-sketch-label-ink, var(--ph-sketch-ink)); font-family: ${fontSans}; font-weight: 600; }
  `;

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.round(scene.width * scale)));
  clone.setAttribute('height', String(Math.round(scene.height * scale)));
  clone.setAttribute('viewBox', `0 0 ${scene.width} ${scene.height}`);

  // Strip entrance animation states so standalone exports render immediately at 100% visibility.
  clone.querySelectorAll('.is-entering').forEach((el) => {
    el.classList.remove('is-entering');
    (el as SVGElement).style.removeProperty('--ph-sketch-delay');
  });
  clone.querySelectorAll('.schema-sketch-stroke-path').forEach((el) => {
    el.removeAttribute('pathLength');
    if (el.classList.contains('is-solid-draw')) {
      el.removeAttribute('stroke-dasharray');
      el.removeAttribute('stroke-dashoffset');
    }
  });

  const defs = clone.querySelector('defs') ?? document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  if (!defs.parentNode) {
    clone.insertBefore(defs, clone.firstChild);
  }
  const styleNode = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleNode.textContent = inlineCss;
  defs.appendChild(styleNode);

  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('x', '0');
  bgRect.setAttribute('y', '0');
  bgRect.setAttribute('width', String(scene.width));
  bgRect.setAttribute('height', String(scene.height));
  bgRect.setAttribute('fill', boardBg);
  const firstPattern = defs.querySelector('pattern');
  const hasDotRect = Boolean(clone.querySelector('.schema-sketch-dot-bg-rect'));
  const dotBgRect = !hasDotRect && firstPattern?.id
    ? (() => {
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', '0');
        rect.setAttribute('y', '0');
        rect.setAttribute('width', String(scene.width));
        rect.setAttribute('height', String(scene.height));
        rect.setAttribute('fill', `url(#${firstPattern.id})`);
        return rect;
      })()
    : null;
  if (defs.nextSibling) {
    clone.insertBefore(bgRect, defs.nextSibling);
    if (dotBgRect) {
      clone.insertBefore(dotBgRect, bgRect.nextSibling);
    }
  } else {
    clone.appendChild(bgRect);
    if (dotBgRect) {
      clone.appendChild(dotBgRect);
    }
  }

  return new XMLSerializer().serializeToString(clone);
}

export const SketchBlockView: React.FC<SketchBlockViewProps> = ({
  block,
  compact = false,
  isolateInteractions = false,
  replayMotion = null,
  surfaceMode = 'card',
  inkStyleOverride,
  onExportVideo,
  isExportingVideo = false,
}) => {
  const { resolvedLocale, t } = useI18n();
  const rawId = useId();
  const dotPatternId = useMemo(
    () => `ph-sketch-dots-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [rawId],
  );
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const normalized = useMemo(() => normalizeSketchBlock(block), [block]);
  const [styleMode, setStyleMode] = useState<SketchStyle>(normalized.style);
  const isWhiteboard = surfaceMode === 'whiteboard' && !compact;
  const effectiveStyle: SketchStyle = isWhiteboard && inkStyleOverride ? inkStyleOverride : styleMode;
  const [zoomPref, setZoomPref] = useState<SketchZoomPreference>('auto');
  const [stageMetrics, setStageMetrics] = useState<{
    stageWidth: number;
    containerHeight: number;
  }>({ stageWidth: 0, containerHeight: 0 });

  useEffect(() => {
    setStyleMode(normalized.style);
  }, [normalized.style]);

  useEffect(() => {
    setZoomPref('auto');
  }, [normalized.width]);

  const scene = useMemo(
    () => buildSketchRenderScene(normalized, effectiveStyle),
    [normalized, effectiveStyle],
  );

  useEffect(() => {
    if (compact) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const focusScrollParent = stageEl.closest(
      '.rich-artifact-card-body, .artifact-focus-body, .artifact-graph-detail-body',
    );
    const cardScrollParent = stageEl.closest('.schema-card-body');
    const boundedScrollParents = [focusScrollParent, cardScrollParent].filter(
      (el): el is Element => Boolean(el),
    );

    const measure = () => {
      const nextStageWidth = Math.round(
        stageEl.clientWidth || stageEl.getBoundingClientRect().width,
      );
      const positiveHeights = boundedScrollParents
        .map((el) => Math.round(el.clientHeight || el.getBoundingClientRect().height))
        .filter((h) => h > 0);
      const nextContainerHeight =
        positiveHeights.length > 0
          ? Math.min(...positiveHeights)
          : typeof window !== 'undefined'
            ? Math.round(window.innerHeight * 0.7)
            : 0;
      if (nextStageWidth > 0) {
        setStageMetrics((prev) =>
          prev.stageWidth === nextStageWidth && prev.containerHeight === nextContainerHeight
            ? prev
            : { stageWidth: nextStageWidth, containerHeight: nextContainerHeight },
        );
      }
    };

    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(stageEl);
      for (const parent of boundedScrollParents) {
        observer.observe(parent);
      }
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [compact, scene.shapes.length]);

  const displayLayout = useMemo(
    () =>
      computeSketchDisplayLayout({
        sceneWidth: scene.width,
        sceneHeight: scene.height,
        stageWidth: stageMetrics.stageWidth,
        containerHeight: stageMetrics.containerHeight,
        compact,
        zoomPref,
      }),
    [
      scene.width,
      scene.height,
      stageMetrics.stageWidth,
      stageMetrics.containerHeight,
      compact,
      zoomPref,
    ],
  );

  const knownIdsRef = useRef<Set<string>>(new Set());
  const prevReplayEpochRef = useRef<number>(replayMotion?.epoch ?? 0);
  const prevReplayAnimateRef = useRef<boolean>(replayMotion?.animateForward ?? false);
  const prevReplayStepSeqRef = useRef<number | undefined>(replayMotion?.stepSeq);
  const prevShapesSignatureRef = useRef<string>(scene.shapes.map((s) => s.shape.id).join('\0'));
  const [enteringIds, setEnteringIds] = useState<Set<string>>(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      for (const s of scene.shapes) {
        knownIdsRef.current.add(s.shape.id);
      }
      return new Set();
    }
    if (replayMotion && replayMotion.epoch > 0) {
      for (const s of scene.shapes) {
        knownIdsRef.current.add(s.shape.id);
      }
      if (!replayMotion.animateForward) {
        return new Set();
      }
      return new Set(
        scene.shapes
          .filter((s) => replayMotion.addedShapeIds.has(s.shape.id))
          .map((s) => s.shape.id),
      );
    }
    const initial = new Set<string>();
    for (const s of scene.shapes) {
      knownIdsRef.current.add(s.shape.id);
      initial.add(s.shape.id);
    }
    return initial;
  });

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shapesSignature = scene.shapes.map((s) => s.shape.id).join('\0');
    const shapesChanged = shapesSignature !== prevShapesSignatureRef.current;
    prevShapesSignatureRef.current = shapesSignature;

    if (replayMotion) {
      const epochChanged = replayMotion.epoch !== prevReplayEpochRef.current;
      const animateFlippedOff =
        prevReplayAnimateRef.current && !replayMotion.animateForward;
      const stepSeqChanged =
        replayMotion.stepSeq !== undefined &&
        prevReplayStepSeqRef.current !== undefined &&
        replayMotion.stepSeq !== prevReplayStepSeqRef.current;
      prevReplayEpochRef.current = replayMotion.epoch;
      prevReplayAnimateRef.current = replayMotion.animateForward;
      prevReplayStepSeqRef.current = replayMotion.stepSeq;

      knownIdsRef.current = new Set(scene.shapes.map((s) => s.shape.id));

      if (epochChanged) {
        if (replayMotion.animateForward && !prefersReduced) {
          setEnteringIds(
            new Set(
              scene.shapes
                .filter((s) => replayMotion.addedShapeIds.has(s.shape.id))
                .map((s) => s.shape.id),
            ),
          );
        } else {
          setEnteringIds(new Set());
        }
        return;
      }

      if (!replayMotion.animateForward && (animateFlippedOff || shapesChanged || stepSeqChanged)) {
        setEnteringIds(new Set());
      }
      return;
    }

    const newlyAdded: string[] = [];
    for (const s of scene.shapes) {
      if (!knownIdsRef.current.has(s.shape.id)) {
        knownIdsRef.current.add(s.shape.id);
        newlyAdded.push(s.shape.id);
      }
    }
    if (newlyAdded.length > 0 && !prefersReduced) {
      setEnteringIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyAdded) next.add(id);
        return next;
      });
    }
  }, [scene.shapes, replayMotion]);

  useEffect(() => {
    if (enteringIds.size === 0) return undefined;
    const maxStagger = Math.min(scene.shapes.length * 24, 320);
    const timer = window.setTimeout(() => {
      setEnteringIds(new Set());
    }, maxStagger + 440);
    return () => window.clearTimeout(timer);
  }, [enteringIds.size, scene.shapes.length]);

  const [exportSavedKind, setExportSavedKind] = useState<'svg' | 'png' | 'video' | null>(null);
  const [localExportingVideo, setLocalExportingVideo] = useState(false);
  const exportFeedbackTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (exportFeedbackTimerRef.current !== null) {
        window.clearTimeout(exportFeedbackTimerRef.current);
      }
    },
    [],
  );

  const flashExportSaved = useCallback((kind: 'svg' | 'png' | 'video') => {
    setExportSavedKind(kind);
    if (exportFeedbackTimerRef.current !== null) {
      window.clearTimeout(exportFeedbackTimerRef.current);
    }
    exportFeedbackTimerRef.current = window.setTimeout(() => {
      setExportSavedKind(null);
    }, 1400);
  }, []);

  const handleExportSvg = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      const svgEl = svgRef.current;
      if (!svgEl) return;
      const markup = buildStandaloneSvgMarkup(svgEl, scene, 1);
      const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
      const fileSlug = sanitizeExportFilename(scene.title ?? block.id, 'pulse-hub-sketch');
      triggerBlobDownload(blob, `${fileSlug}.svg`);
      flashExportSaved('svg');
    },
    [block.id, flashExportSaved, isolateInteractions, scene],
  );

  const handleExportPng = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      const svgEl = svgRef.current;
      if (!svgEl) return;
      const exportSize = computeSketchPngExportSize(scene.width, scene.height, 2);
      const markup = buildStandaloneSvgMarkup(svgEl, scene, exportSize.scale);
      const svgBlob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
      const blobUrl = URL.createObjectURL(svgBlob);
      const img = new Image();
      const fileSlug = sanitizeExportFilename(scene.title ?? block.id, 'pulse-hub-sketch');
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = exportSize.pixelWidth;
          canvas.height = exportSize.pixelHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((pngBlob) => {
            if (pngBlob) {
              triggerBlobDownload(pngBlob, `${fileSlug}.png`);
              flashExportSaved('png');
            }
          }, 'image/png');
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
      };
      img.src = blobUrl;
    },
    [block.id, flashExportSaved, isolateInteractions, scene],
  );

  const handleExportVideo = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      if (onExportVideo) {
        onExportVideo({ ...block, style: effectiveStyle }, effectiveStyle);
        return;
      }
      if (localExportingVideo) return;
      setLocalExportingVideo(true);
      const snapshots = synthesizeSketchVideoSnapshots(block, {
        artifactId: block.id ?? 'sketch-board',
        title: scene.title ?? block.id ?? 'Sketch',
        styleOverride: effectiveStyle,
      });
      const plan = planRichVideoKeyframes(snapshots, {
        artifactId: block.id ?? 'sketch-board',
        title: scene.title ?? block.id ?? 'Sketch',
        locale: resolvedLocale,
        sketchStyleOverride: effectiveStyle,
      });
      const palette = resolveGraphVideoPalette(document.documentElement);
      void exportRichReplayVideo({
        plan,
        palette,
        locale: resolvedLocale,
        sketchStyleOverride: effectiveStyle,
      })
        .then((res) => {
          triggerBrowserBlobDownload(res.blob, res.filename);
          flashExportSaved('video');
        })
        .catch(() => {
          // Ignore standalone export failure silently
        })
        .finally(() => {
          setLocalExportingVideo(false);
        });
    },
    [
      block,
      effectiveStyle,
      flashExportSaved,
      isolateInteractions,
      localExportingVideo,
      onExportVideo,
      resolvedLocale,
      scene.title,
    ],
  );

  const stopProp = isolateInteractions
    ? (e: React.PointerEvent) => e.stopPropagation()
    : undefined;

  if (scene.shapes.length === 0) {
    return (
      <div
        className={`schema-sketch-block ${isWhiteboard ? 'is-whiteboard-surface' : ''}`}
        data-testid="schema-sketch"
        data-sketch-style={effectiveStyle}
        data-sketch-surface={isWhiteboard ? 'whiteboard' : 'card'}
        data-sketch-layout={scene.layout}
        data-sketch-settled="true"
      >
        {scene.title && <div className="schema-sketch-title">{scene.title}</div>}
        <div className="schema-empty">{t.cards.sketchEmpty}</div>
      </div>
    );
  }

  const isSettled = enteringIds.size === 0;
  const strokeWidth = effectiveStyle === 'hand' ? 1.4 : 1.35;
  const showHeading = Boolean(scene.title || (!compact && scene.subtitle));

  const renderToolbar = (floatingHover: boolean) => (
    <div
      className={`schema-sketch-toolbar ${floatingHover ? 'is-floating-hover' : ''}`}
      onPointerDown={stopProp}
    >
      {!isWhiteboard && (
        <div
          className="schema-sketch-style-toggle"
          role="group"
          aria-label={t.cards.sketchStyleToggleAria}
        >
          <button
            type="button"
            className={`schema-sketch-tool-btn ${effectiveStyle === 'clean' ? 'is-active' : ''}`}
            data-testid="sketch-style-clean-btn"
            aria-pressed={effectiveStyle === 'clean'}
            onClick={(e) => {
              if (isolateInteractions) e.stopPropagation();
              setStyleMode('clean');
            }}
          >
            {t.cards.sketchStyleClean}
          </button>
          <button
            type="button"
            className={`schema-sketch-tool-btn ${effectiveStyle === 'hand' ? 'is-active' : ''}`}
            data-testid="sketch-style-hand-btn"
            aria-pressed={effectiveStyle === 'hand'}
            onClick={(e) => {
              if (isolateInteractions) e.stopPropagation();
              setStyleMode('hand');
            }}
          >
            {t.cards.sketchStyleHand}
          </button>
        </div>
      )}

      {!compact && displayLayout.canToggleZoom && (
        <div
          className="schema-sketch-style-toggle"
          role="group"
          aria-label={t.cards.sketchZoomToggleAria}
        >
          <button
            type="button"
            className={`schema-sketch-tool-btn ${displayLayout.mode === 'fit' ? 'is-active' : ''}`}
            data-testid="sketch-zoom-fit-btn"
            aria-pressed={displayLayout.mode === 'fit'}
            onClick={(e) => {
              if (isolateInteractions) e.stopPropagation();
              setZoomPref('fit');
            }}
          >
            {t.cards.sketchZoomFit}
          </button>
          <button
            type="button"
            className={`schema-sketch-tool-btn ${displayLayout.mode === 'full' ? 'is-active' : ''}`}
            data-testid="sketch-zoom-full-btn"
            aria-pressed={displayLayout.mode === 'full'}
            onClick={(e) => {
              if (isolateInteractions) e.stopPropagation();
              setZoomPref('full');
            }}
          >
            {t.cards.sketchZoomFull}
          </button>
        </div>
      )}

      {!compact && (
        <>
          <button
            type="button"
            className="schema-sketch-tool-btn schema-sketch-export-btn"
            data-testid="sketch-export-svg-btn"
            title={t.cards.sketchExportSvgTitle}
            onClick={handleExportSvg}
          >
            {exportSavedKind === 'svg' ? t.cards.sketchExportDone : t.cards.sketchExportSvg}
          </button>
          <button
            type="button"
            className="schema-sketch-tool-btn schema-sketch-export-btn"
            data-testid="sketch-export-png-btn"
            title={t.cards.sketchExportPngTitle}
            onClick={handleExportPng}
          >
            {exportSavedKind === 'png' ? t.cards.sketchExportDone : t.cards.sketchExportPng}
          </button>
          <button
            type="button"
            className="schema-sketch-tool-btn schema-sketch-export-btn"
            data-testid="sketch-export-video-btn"
            title={t.cards.sketchExportVideoTitle}
            disabled={isExportingVideo || localExportingVideo}
            onClick={handleExportVideo}
          >
            {exportSavedKind === 'video' ? t.cards.sketchExportDone : t.cards.sketchExportVideo}
          </button>
        </>
      )}
    </div>
  );

  return (
    <div
      className={`schema-sketch-block ${isWhiteboard ? 'is-whiteboard-surface' : ''}`}
      data-testid="schema-sketch"
      data-sketch-style={effectiveStyle}
      data-sketch-surface={isWhiteboard ? 'whiteboard' : 'card'}
      data-sketch-zoom-mode={displayLayout.mode}
      data-sketch-scale={displayLayout.scale.toFixed(3)}
      data-sketch-layout={scene.layout}
      data-shape-count={scene.shapes.length}
      data-sketch-settled={isSettled ? 'true' : 'false'}
    >
      {(showHeading || compact) && (
        <div className="schema-sketch-header">
          <div className="schema-sketch-heading">
            {scene.title && (
              <div className="schema-sketch-title" title={scene.title}>
                {scene.title}
              </div>
            )}
            {!compact && scene.subtitle && (
              <div className="schema-sketch-subtitle" title={scene.subtitle}>
                {scene.subtitle}
              </div>
            )}
          </div>
          {compact && renderToolbar(false)}
        </div>
      )}

      <div
        ref={stageRef}
        className={[
          'schema-sketch-stage',
          displayLayout.needsHorizontalScroll ? 'is-scrollable-x' : '',
          displayLayout.isVerticalScroll ? 'is-vertical-scroll' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-testid="schema-sketch-stage"
      >
        {!compact && renderToolbar(true)}
        <svg
          ref={svgRef}
          className="schema-sketch-svg"
          data-testid="schema-sketch-svg"
          viewBox={`0 0 ${scene.width} ${scene.height}`}
          style={
            displayLayout.displayWidth !== null && displayLayout.displayHeight !== null
              ? {
                  width: displayLayout.displayWidth,
                  height: displayLayout.displayHeight,
                }
              : undefined
          }
          role="img"
          aria-label={scene.title ?? 'Sketch board'}
        >
          <defs>
            <pattern
              id={dotPatternId}
              width="16"
              height="16"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1.5" cy="1.5" r="0.85" className="schema-sketch-dot" />
            </pattern>
          </defs>

          {!isWhiteboard && (
            <rect
              className="schema-sketch-dot-bg-rect"
              x={0}
              y={0}
              width={scene.width}
              height={scene.height}
              fill={`url(#${dotPatternId})`}
            />
          )}

          <g className="schema-sketch-shapes">
            {scene.shapes.map((item, idx) => {
              const {
                shape,
                fillMode,
                fillPaths,
                strokePaths,
                labelLayout,
                textLayout,
                connectorBadge,
              } = item;
              const isEntering = enteringIds.has(shape.id);
              const delayMs = Math.min(idx * 24, 320);
              const shapeClass = [
                'schema-sketch-shape',
                `schema-sketch-shape--${shape.color}`,
                shape.kind === 'text' ? 'is-text-only' : '',
                isEntering ? 'is-entering' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <g
                  key={shape.id}
                  className={shapeClass}
                  data-testid="schema-sketch-shape"
                  data-shape-id={shape.id}
                  data-shape-kind={shape.kind}
                  data-shape-color={shape.color}
                  data-shape-fill-mode={fillMode}
                  data-seed={item.seed}
                  data-entering={isEntering ? 'true' : 'false'}
                  style={
                    isEntering
                      ? ({ '--ph-sketch-delay': `${delayMs}ms` } as React.CSSProperties)
                      : undefined
                  }
                >
                  {fillPaths.map((d, pIdx) => (
                    <path
                      key={`fill-${pIdx}`}
                      d={d}
                      className={
                        fillMode === 'tint'
                          ? 'schema-sketch-fill-path is-card-tint'
                          : 'schema-sketch-fill-path'
                      }
                    />
                  ))}

                  {strokePaths.map((d, pIdx) => (
                    <path
                      key={`stroke-${pIdx}`}
                      d={d}
                      className={`schema-sketch-stroke-path ${
                        shape.dashed ? 'is-dashed-draw' : 'is-solid-draw'
                      }`}
                      strokeWidth={strokeWidth}
                      strokeDasharray={shape.dashed ? '6 4' : undefined}
                      pathLength={isEntering && !shape.dashed ? 100 : undefined}
                    />
                  ))}

                  {labelLayout && labelLayout.lines.length > 0 && (
                    <text
                      className="schema-sketch-label"
                      x={labelLayout.x}
                      fontSize={labelLayout.fontSize}
                      textAnchor={labelLayout.anchor}
                    >
                      {labelLayout.lines.map((line, lIdx) => (
                        <tspan
                          key={lIdx}
                          x={labelLayout.x}
                          y={Number((labelLayout.y + lIdx * labelLayout.lineHeight).toFixed(2))}
                        >
                          {line}
                        </tspan>
                      ))}
                    </text>
                  )}

                  {textLayout && textLayout.lines.length > 0 && (
                    <text
                      className="schema-sketch-text"
                      x={textLayout.x}
                      fontSize={textLayout.fontSize}
                      textAnchor={textLayout.anchor}
                    >
                      {textLayout.lines.map((line, lIdx) => (
                        <tspan
                          key={lIdx}
                          x={textLayout.x}
                          y={Number((textLayout.startY + lIdx * textLayout.lineHeight).toFixed(2))}
                        >
                          {line}
                        </tspan>
                      ))}
                    </text>
                  )}

                  {connectorBadge && (
                    <g className="schema-sketch-badge-group">
                      <rect
                        className="schema-sketch-badge-bg"
                        x={connectorBadge.cx - connectorBadge.w / 2}
                        y={connectorBadge.cy - connectorBadge.h / 2}
                        width={connectorBadge.w}
                        height={connectorBadge.h}
                        rx={4}
                        ry={4}
                      />
                      <text
                        className="schema-sketch-badge-text"
                        x={connectorBadge.cx}
                        fontSize={connectorBadge.fontSize}
                        textAnchor="middle"
                      >
                        {connectorBadge.lines.map((line, lIdx) => {
                          const lineH = Math.round(connectorBadge.fontSize * 1.3);
                          const baseTop =
                            connectorBadge.cy -
                            (connectorBadge.lines.length * lineH) / 2 +
                            connectorBadge.fontSize * 0.88;
                          return (
                            <tspan
                              key={lIdx}
                              x={connectorBadge.cx}
                              y={Number((baseTop + lIdx * lineH).toFixed(2))}
                            >
                              {line}
                            </tspan>
                          );
                        })}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
};
