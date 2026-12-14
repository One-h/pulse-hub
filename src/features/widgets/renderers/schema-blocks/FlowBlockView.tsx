import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '@shared/i18n';
import {
  normalizeFlowBlock,
  type FlowBlock,
  type RichReplayMotionSignal,
  type RichSurfaceMode,
  type SchemaTone,
  type SketchColor,
  type SketchStyle,
} from '../schemaBlocks';
import {
  buildFlowRoughScene,
  computeFlowLayout,
  type FlowLayoutEdge,
  type FlowLayoutNode,
  type FlowLayoutResult,
  type FlowRenderScene,
} from './flowLayout';
import { computeSketchPngExportSize, SKETCH_COLORS } from './sketchLayout';
import '../schema-sketch.css';
import '../schema-rich-blocks-viz.css';
import '../schema-whiteboard.css';

export interface FlowBlockViewProps {
  block: FlowBlock;
  availableTabs?: ReadonlyMap<string, string>;
  onSelectTab?: (tabId: string) => void;
  compact?: boolean;
  isolateInteractions?: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  surfaceMode?: RichSurfaceMode;
  inkStyleOverride?: SketchStyle;
  onExportVideo?: (block: FlowBlock, style: SketchStyle) => void;
  isExportingVideo?: boolean;
}

type EdgeToneKey = 'neutral' | SchemaTone;
type EdgeMarkerKey = EdgeToneKey | `color-${SketchColor}`;

const EDGE_TONE_KEYS: readonly EdgeToneKey[] = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger',
  'muted',
];

const LABEL_LINE_HEIGHT = 16;
const SUBLABEL_LINE_HEIGHT = 14;
const LABEL_SUBLABEL_GAP = 3;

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

function resolveNodeTargetTab(
  node: FlowLayoutNode,
  availableTabs?: ReadonlyMap<string, string>,
  onSelectTab?: (tabId: string) => void,
): string | null {
  if (!onSelectTab) return null;
  if (availableTabs) {
    if (node.targetTab && availableTabs.has(node.targetTab)) {
      return node.targetTab;
    }
    if (!node.targetTab && availableTabs.has(node.id)) {
      return node.id;
    }
    return null;
  }
  return node.targetTab ?? null;
}

function resolveEdgeTone(edge: FlowLayoutEdge): EdgeToneKey {
  if (edge.tone) return edge.tone;
  if (edge.kind === 'back') return 'warning';
  return 'neutral';
}

function resolveEdgeMarkerKey(edge: FlowLayoutEdge): EdgeMarkerKey {
  if (edge.color && edge.color !== 'default') {
    return `color-${edge.color}`;
  }
  return resolveEdgeTone(edge);
}

function buildDiamondPolygonPoints(node: Pick<FlowLayoutNode, 'x' | 'y' | 'width' | 'height' | 'cx' | 'cy'>): string {
  return `${node.cx},${node.y} ${node.x + node.width},${node.cy} ${node.cx},${node.y + node.height} ${node.x},${node.cy}`;
}

function buildStandaloneFlowSvgMarkup(
  svgEl: SVGSVGElement,
  layout: FlowLayoutResult,
  _scene: FlowRenderScene | null,
  isWhiteboard: boolean,
): string {
  const computed = window.getComputedStyle(svgEl);
  const readVar = (name: string, fallback: string): string => {
    const val = computed.getPropertyValue(name).trim();
    return val || fallback;
  };

  const boardBg = isWhiteboard
    ? readVar('--ph-wb-bg', readVar('--ph-sketch-board-bg', '#13151a'))
    : readVar('--ph-sketch-board-bg', '#13151a');
  const boardDot = readVar('--ph-sketch-board-dot', 'rgba(255,255,255,0.08)');
  const surfaceBg = readVar('--ph-surface', '#181b22');
  const borderStrong = readVar('--ph-border-strong', 'rgba(148, 163, 184, 0.38)');
  const textPrimary = readVar('--ph-card-text', readVar('--ph-text-primary', '#f1f5f9'));
  const textSecondary = readVar('--ph-text-secondary', '#94a3b8');
  const textMuted = readVar('--ph-text-muted', '#64748b');
  const accent = readVar('--ph-card-accent', readVar('--ph-accent', '#60a5fa'));
  const success = readVar('--ph-success', '#34d399');
  const warning = readVar('--ph-warning', '#fb923c');
  const danger = readVar('--ph-danger', '#fb7185');
  const badgeBg = readVar('--ph-sketch-badge-bg', 'rgba(19, 21, 26, 0.92)');
  const fontSans = readVar(
    '--ph-font-sans',
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif",
  );
  const fontMono = readVar('--ph-font-mono', 'ui-monospace, SFMono-Regular, Menlo, monospace');

  const colorRules = SKETCH_COLORS.map((colorName) => {
    const ink = readVar(
      `--ph-sketch-ink-${colorName}`,
      colorName === 'default' ? 'rgba(203, 213, 225, 0.42)' : '#e5e7eb',
    );
    const fill = readVar(`--ph-sketch-fill-${colorName}`, 'rgba(226, 232, 240, 0.08)');
    return `.schema-flow-color-${colorName} { --ph-flow-color-ink: ${ink}; --ph-flow-color-fill: ${fill}; }`;
  }).join('\n');

  const inlineCss = `
    ${colorRules}
    .schema-flow-arrow-head.is-neutral { fill: ${textSecondary}; }
    .schema-flow-arrow-head.is-accent { fill: ${accent}; }
    .schema-flow-arrow-head.is-success { fill: ${success}; }
    .schema-flow-arrow-head.is-warning { fill: ${warning}; }
    .schema-flow-arrow-head.is-danger { fill: ${danger}; }
    .schema-flow-arrow-head.is-muted { fill: ${textMuted}; }
    ${SKETCH_COLORS.map((c) => `.schema-flow-arrow-head.is-color-${c} { fill: ${readVar(`--ph-sketch-ink-${c}`, '#94a3b8')}; }`).join('\n')}
    .schema-flow-group-fill { fill: var(--ph-flow-color-fill, rgba(156,163,175,0.08)); stroke: none; }
    .schema-flow-group-stroke { fill: none; stroke: var(--ph-flow-color-ink, ${borderStrong}); stroke-dasharray: 6 4; opacity: 0.72; }
    .schema-flow-group-title { fill: var(--ph-flow-color-ink, ${textSecondary}); font-family: ${fontSans}; font-size: 11px; font-weight: 600; }
    .schema-flow-edge-path { fill: none; stroke: ${textSecondary}; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; opacity: 0.88; }
    .schema-flow-edge-path.is-tone-accent { stroke: ${accent}; }
    .schema-flow-edge-path.is-tone-success { stroke: ${success}; }
    .schema-flow-edge-path.is-tone-warning { stroke: ${warning}; }
    .schema-flow-edge-path.is-tone-danger { stroke: ${danger}; }
    .schema-flow-edge-path.is-tone-muted { stroke: ${textMuted}; }
    .schema-flow-edge-path.is-colored { stroke: var(--ph-flow-color-ink); }
    .schema-flow-edge-path.is-dashed { stroke-dasharray: 5 4; }
    .schema-flow-node-box { fill: ${surfaceBg}; stroke: ${borderStrong}; stroke-width: 1.25; }
    .schema-flow-node-box.is-rough-backed { fill: transparent; stroke: none; }
    .schema-flow-node-rough-fill { fill: var(--ph-flow-color-fill, rgba(226,232,240,0.08)); stroke: none; }
    .schema-flow-node-rough-stroke { fill: none; stroke: var(--ph-flow-color-ink, ${borderStrong}); stroke-linecap: round; stroke-linejoin: round; }
    .schema-flow-node.schema-flow-state-todo .schema-flow-node-rough-stroke { stroke-dasharray: 5 4; }
    .schema-flow-node.schema-flow-state-dim { opacity: 0.5; }
    .schema-flow-node-accent { fill: var(--ph-flow-color-ink, ${borderStrong}); }
    .schema-flow-node-label { fill: ${textPrimary}; font-family: ${fontSans}; font-size: 12px; font-weight: 600; }
    .schema-flow-node-sublabel { fill: ${textSecondary}; font-family: ${fontMono}; font-size: 10.5px; }
    .schema-flow-edge-label-bg { fill: ${badgeBg}; stroke: ${borderStrong}; stroke-width: 1; }
    .schema-flow-edge-label-text { fill: ${textSecondary}; font-family: ${fontMono}; font-size: 10px; font-weight: 500; }
  `;

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const exportWidth = Math.max(1, Math.round(layout.width));
  const exportHeight = Math.max(1, Math.round(layout.height));
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(exportWidth));
  clone.setAttribute('height', String(exportHeight));
  clone.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
  clone.removeAttribute('class');

  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent = inlineCss;
  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('x', '0');
  bgRect.setAttribute('y', '0');
  bgRect.setAttribute('width', String(layout.width));
  bgRect.setAttribute('height', String(layout.height));
  bgRect.setAttribute('fill', boardBg);

  const defsPattern = document.createElementNS('http://www.w3.org/2000/svg', 'pattern');
  defsPattern.setAttribute('id', 'flow-export-dot-grid');
  defsPattern.setAttribute('width', '20');
  defsPattern.setAttribute('height', '20');
  defsPattern.setAttribute('patternUnits', 'userSpaceOnUse');
  const dotCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  dotCircle.setAttribute('cx', '10');
  dotCircle.setAttribute('cy', '10');
  dotCircle.setAttribute('r', '1');
  dotCircle.setAttribute('fill', boardDot);
  defsPattern.appendChild(dotCircle);

  let existingDefs = clone.querySelector('defs');
  if (!existingDefs) {
    existingDefs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    clone.insertBefore(existingDefs, clone.firstChild);
  }
  existingDefs.appendChild(defsPattern);

  const dotRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  dotRect.setAttribute('x', '0');
  dotRect.setAttribute('y', '0');
  dotRect.setAttribute('width', String(layout.width));
  dotRect.setAttribute('height', String(layout.height));
  dotRect.setAttribute('fill', 'url(#flow-export-dot-grid)');

  clone.insertBefore(dotRect, clone.firstChild);
  clone.insertBefore(bgRect, clone.firstChild);
  clone.insertBefore(styleEl, clone.firstChild);

  const serialized = new XMLSerializer().serializeToString(clone);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`;
}

export const FlowBlockView: React.FC<FlowBlockViewProps> = ({
  block,
  availableTabs,
  onSelectTab,
  compact = false,
  isolateInteractions = false,
  replayMotion = null,
  surfaceMode = 'card',
  inkStyleOverride,
  onExportVideo,
  isExportingVideo = false,
}) => {
  const { t } = useI18n();
  const rawId = useId();
  const markerPrefix = useMemo(
    () => `ph-flow-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [rawId],
  );
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const normalized = useMemo(() => normalizeFlowBlock(block), [block]);
  const isWhiteboard = surfaceMode === 'whiteboard';

  const [styleMode, setStyleMode] = useState<SketchStyle>(() => normalized.style ?? 'clean');
  useEffect(() => {
    if (normalized.style) {
      setStyleMode(normalized.style);
    }
  }, [normalized.style]);

  const effectiveStyle: SketchStyle = isWhiteboard
    ? (inkStyleOverride ?? normalized.style ?? 'clean')
    : styleMode;

  const layout = useMemo(() => computeFlowLayout(normalized), [normalized]);

  // Cache rough.js path geometry on [layout, effectiveStyle] so hover/replay renders at 0 FPS idle.
  const useRough = isWhiteboard || effectiveStyle === 'hand' || layout.groups.length > 0;
  const roughScene = useMemo(
    () => (useRough ? buildFlowRoughScene(layout, effectiveStyle) : null),
    [useRough, layout, effectiveStyle],
  );

  // Single-shot step-replay entrance animation (auto-clears to settled 0 FPS idle).
  const knownNodeIdsRef = useRef<Set<string>>(new Set());
  const prevReplayEpochRef = useRef<number>(replayMotion?.epoch ?? 0);
  const prevReplayStepSeqRef = useRef<number | undefined>(replayMotion?.stepSeq);
  const prevReplayAnimateRef = useRef<boolean>(Boolean(replayMotion?.animateForward));
  const prevNodeSigRef = useRef<string>(layout.nodes.map((n) => n.id).join('\0'));

  const [enteringIds, setEnteringIds] = useState<Set<string>>(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      for (const n of layout.nodes) knownNodeIdsRef.current.add(n.id);
      return new Set();
    }
    if (replayMotion && replayMotion.epoch > 0) {
      for (const n of layout.nodes) knownNodeIdsRef.current.add(n.id);
      if (!replayMotion.animateForward) return new Set();
      return new Set(
        layout.nodes.filter((n) => replayMotion.addedShapeIds.has(n.id)).map((n) => n.id),
      );
    }
    for (const n of layout.nodes) knownNodeIdsRef.current.add(n.id);
    return new Set();
  });

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sig = layout.nodes.map((n) => n.id).join('\0');
    const nodesChanged = sig !== prevNodeSigRef.current;
    prevNodeSigRef.current = sig;

    if (replayMotion) {
      const epochChanged = replayMotion.epoch !== prevReplayEpochRef.current;
      const animateFlippedOff = prevReplayAnimateRef.current && !replayMotion.animateForward;
      const stepSeqChanged =
        replayMotion.stepSeq !== undefined &&
        prevReplayStepSeqRef.current !== undefined &&
        replayMotion.stepSeq !== prevReplayStepSeqRef.current;
      prevReplayEpochRef.current = replayMotion.epoch;
      prevReplayAnimateRef.current = replayMotion.animateForward;
      prevReplayStepSeqRef.current = replayMotion.stepSeq;
      knownNodeIdsRef.current = new Set(layout.nodes.map((n) => n.id));

      if (epochChanged) {
        if (replayMotion.animateForward && !prefersReduced) {
          setEnteringIds(
            new Set(
              layout.nodes.filter((n) => replayMotion.addedShapeIds.has(n.id)).map((n) => n.id),
            ),
          );
        } else {
          setEnteringIds(new Set());
        }
        return;
      }

      if (!replayMotion.animateForward && (animateFlippedOff || nodesChanged || stepSeqChanged)) {
        setEnteringIds(new Set());
      }
      return;
    }

    const newlyAdded: string[] = [];
    for (const n of layout.nodes) {
      if (!knownNodeIdsRef.current.has(n.id)) {
        knownNodeIdsRef.current.add(n.id);
        newlyAdded.push(n.id);
      }
    }
    if (newlyAdded.length > 0 && !prefersReduced) {
      setEnteringIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyAdded) next.add(id);
        return next;
      });
    }
  }, [layout.nodes, replayMotion]);

  useEffect(() => {
    if (enteringIds.size === 0) return undefined;
    const maxStagger = Math.min(layout.nodes.length * 24, 320);
    const timer = window.setTimeout(() => {
      setEnteringIds(new Set());
    }, maxStagger + 440);
    return () => window.clearTimeout(timer);
  }, [enteringIds.size, layout.nodes.length]);

  const [exportSavedKind, setExportSavedKind] = useState<'svg' | 'png' | 'video' | null>(null);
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
      exportFeedbackTimerRef.current = null;
    }, 1500);
  }, []);

  const handleExportSvg = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      const svgEl = svgRef.current;
      if (!svgEl) return;
      const markup = buildStandaloneFlowSvgMarkup(svgEl, layout, roughScene, isWhiteboard);
      const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
      const baseName = sanitizeExportFilename(normalized.label, 'flow');
      triggerBlobDownload(blob, `${baseName}.svg`);
      flashExportSaved('svg');
    },
    [flashExportSaved, isWhiteboard, isolateInteractions, layout, normalized.label, roughScene],
  );

  const handleExportPng = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      const svgEl = svgRef.current;
      if (!svgEl) return;
      const exportSize = computeSketchPngExportSize(layout.width, layout.height, 2);
      const markup = buildStandaloneFlowSvgMarkup(svgEl, layout, roughScene, isWhiteboard);
      const svgBlob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
      const svgUrl = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = exportSize.pixelWidth;
          canvas.height = exportSize.pixelHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, exportSize.pixelWidth, exportSize.pixelHeight);
          canvas.toBlob(
            (pngBlob) => {
              if (!pngBlob) return;
              const baseName = sanitizeExportFilename(normalized.label, 'flow');
              triggerBlobDownload(pngBlob, `${baseName}.png`);
              flashExportSaved('png');
            },
            'image/png',
          );
        } finally {
          URL.revokeObjectURL(svgUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(svgUrl);
      };
      img.src = svgUrl;
    },
    [flashExportSaved, isWhiteboard, isolateInteractions, layout, normalized.label, roughScene],
  );

  const handleExportVideo = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isolateInteractions) e.stopPropagation();
      if (!onExportVideo || isExportingVideo) return;
      onExportVideo(block, effectiveStyle);
      flashExportSaved('video');
    },
    [block, effectiveStyle, flashExportSaved, isExportingVideo, isolateInteractions, onExportVideo],
  );

  const connectedState = useMemo(() => {
    if (!hoveredNodeId) return null;
    const edgeIds = new Set<string>();
    const nodeIds = new Set<string>([hoveredNodeId]);
    for (const edge of layout.edges) {
      if (edge.from === hoveredNodeId || edge.to === hoveredNodeId) {
        edgeIds.add(edge.id);
        nodeIds.add(edge.from);
        nodeIds.add(edge.to);
      }
    }
    return { edgeIds, nodeIds };
  }, [hoveredNodeId, layout.edges]);

  const stopProp = isolateInteractions
    ? (e: React.PointerEvent) => e.stopPropagation()
    : undefined;

  if (layout.nodes.length === 0) {
    return (
      <div
        className={`schema-flow-block ${isWhiteboard ? 'is-whiteboard-surface' : ''}`}
        data-testid="schema-flow"
        data-direction={layout.direction}
        data-flow-style={effectiveStyle}
        data-flow-surface={isWhiteboard ? 'whiteboard' : 'card'}
        data-flow-settled="true"
      >
        {normalized.label && <div className="schema-block-caption">{normalized.label}</div>}
        <div className="schema-empty">{t.cards.flowEmpty}</div>
      </div>
    );
  }

  const isSettled = enteringIds.size === 0;
  const roughGroupById = new Map(
    (roughScene?.groups ?? []).map((g) => [g.group.id, g]),
  );
  const roughNodeById = new Map(
    (roughScene?.nodes ?? []).map((n) => [n.node.id, n]),
  );
  const roughEdgeById = new Map(
    (roughScene?.edges ?? []).map((e) => [e.edge.id, e]),
  );

  const renderToolbar = (floatingHover: boolean) => (
    <div
      className={`schema-sketch-toolbar ${floatingHover ? 'is-floating-hover' : ''}`}
      data-testid="schema-flow-toolbar"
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
            data-testid="flow-style-clean-btn"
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
            data-testid="flow-style-hand-btn"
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

      {!compact && (
        <>
          <button
            type="button"
            className="schema-sketch-tool-btn schema-sketch-export-btn"
            data-testid="flow-export-svg-btn"
            title={t.cards.sketchExportSvgTitle}
            onClick={handleExportSvg}
          >
            {exportSavedKind === 'svg' ? t.cards.sketchExportDone : t.cards.sketchExportSvg}
          </button>
          <button
            type="button"
            className="schema-sketch-tool-btn schema-sketch-export-btn"
            data-testid="flow-export-png-btn"
            title={t.cards.sketchExportPngTitle}
            onClick={handleExportPng}
          >
            {exportSavedKind === 'png' ? t.cards.sketchExportDone : t.cards.sketchExportPng}
          </button>
          {onExportVideo && (
            <button
              type="button"
              className="schema-sketch-tool-btn schema-sketch-export-btn"
              data-testid="flow-export-video-btn"
              title={t.cards.sketchExportVideoTitle}
              disabled={isExportingVideo}
              onClick={handleExportVideo}
            >
              {exportSavedKind === 'video' ? t.cards.sketchExportDone : t.cards.sketchExportVideo}
            </button>
          )}
        </>
      )}
    </div>
  );

  return (
    <div
      className={`schema-flow-block ${isWhiteboard ? 'is-whiteboard-surface' : ''}`}
      data-testid="schema-flow"
      data-direction={layout.direction}
      data-flow-style={effectiveStyle}
      data-flow-surface={isWhiteboard ? 'whiteboard' : 'card'}
      data-flow-settled={isSettled ? 'true' : 'false'}
      data-node-count={layout.nodes.length}
      data-edge-count={layout.edges.length}
      data-group-count={layout.groups.length}
    >
      {(normalized.label || (compact && !isWhiteboard)) && (
        <div className="schema-flow-header">
          {normalized.label && (
            <span className="schema-block-caption" title={normalized.label}>
              {normalized.label}
            </span>
          )}
          {compact && !isWhiteboard && renderToolbar(false)}
        </div>
      )}

      <div
        className="schema-flow-scroll"
        data-testid="schema-flow-scroll"
        onMouseLeave={() => setHoveredNodeId(null)}
      >
        {!compact && (!isWhiteboard || !normalized.label || layout.nodes.length > 0) && renderToolbar(true)}
        <svg
          ref={svgRef}
          className={`schema-flow-svg ${isWhiteboard ? 'is-whiteboard' : ''}`}
          data-testid="schema-flow-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={
            layout.width <= 900
              ? {
                  width: '100%',
                  minWidth: Math.round(layout.width * 0.8),
                  maxWidth: layout.width,
                  height: 'auto',
                }
              : undefined
          }
          role="img"
          aria-label={normalized.label ?? 'Flow diagram'}
        >
          <defs>
            {EDGE_TONE_KEYS.map((toneKey) => (
              <marker
                key={toneKey}
                id={`${markerPrefix}-${toneKey}`}
                viewBox="0 0 10 8"
                refX="8.4"
                refY="4"
                markerWidth="7"
                markerHeight="6"
                orient="auto"
              >
                <path
                  d="M 0.5 0.9 L 9.2 4 L 0.5 7.1 z"
                  className={`schema-flow-arrow-head is-${toneKey}`}
                />
              </marker>
            ))}
            {SKETCH_COLORS.map((colorName) => (
              <marker
                key={`color-${colorName}`}
                id={`${markerPrefix}-color-${colorName}`}
                viewBox="0 0 10 8"
                refX="8.4"
                refY="4"
                markerWidth="7"
                markerHeight="6"
                orient="auto"
              >
                <path
                  d="M 0.5 0.9 L 9.2 4 L 0.5 7.1 z"
                  className={`schema-flow-arrow-head is-color-${colorName}`}
                />
              </marker>
            ))}
          </defs>

          {layout.groups.length > 0 && (
            <g className="schema-flow-groups">
              {layout.groups.map((grp) => {
                const roughGrp = roughGroupById.get(grp.id);
                return (
                  <g
                    key={grp.id}
                    className={`schema-flow-group schema-flow-color-${grp.color}`}
                    data-testid="schema-flow-group"
                    data-group-id={grp.id}
                    data-color={grp.color}
                  >
                    {roughGrp ? (
                      <>
                        {roughGrp.fillPaths.map((d, idx) => (
                          <path key={`gf-${idx}`} d={d} className="schema-flow-group-fill" />
                        ))}
                        {roughGrp.strokePaths.map((d, idx) => (
                          <path key={`gs-${idx}`} d={d} className="schema-flow-group-stroke" />
                        ))}
                      </>
                    ) : (
                      <rect
                        className="schema-flow-group-box"
                        x={grp.x}
                        y={grp.y}
                        width={grp.width}
                        height={grp.height}
                        rx={12}
                        ry={12}
                      />
                    )}
                    {grp.labelLines.length > 0 && (
                      <text className="schema-flow-group-title" x={grp.x + 12} y={grp.y + 17}>
                        {grp.labelLines.map((line, idx) => (
                          <tspan key={idx} x={grp.x + 12} dy={idx === 0 ? 0 : 14}>
                            {line}
                          </tspan>
                        ))}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          <g className="schema-flow-edges">
            {layout.edges.map((edge) => {
              const toneKey = resolveEdgeTone(edge);
              const markerKey = resolveEdgeMarkerKey(edge);
              const isHighlighted = connectedState ? connectedState.edgeIds.has(edge.id) : false;
              const isDimmed = connectedState ? !isHighlighted : false;
              const roughEdge = roughEdgeById.get(edge.id);
              const primaryPath = roughEdge?.strokePaths[0] ?? edge.path;
              const extraPaths = roughEdge?.strokePaths.slice(1) ?? [];
              const classNames = [
                'schema-flow-edge-path',
                `is-${edge.kind}`,
                `is-tone-${toneKey}`,
                edge.color && edge.color !== 'default' ? `is-colored schema-flow-color-${edge.color}` : '',
                edge.dashed ? 'is-dashed' : '',
                isHighlighted ? 'is-highlighted' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <React.Fragment key={edge.id}>
                  <path
                    d={primaryPath}
                    className={classNames}
                    data-testid="schema-flow-edge"
                    data-from={edge.from}
                    data-to={edge.to}
                    data-kind={edge.kind}
                    data-dashed={edge.dashed ? 'true' : 'false'}
                    data-highlighted={isHighlighted ? 'true' : 'false'}
                    markerEnd={`url(#${markerPrefix}-${markerKey})`}
                  />
                  {extraPaths.map((d, idx) => (
                    <path
                      key={`${edge.id}-extra-${idx}`}
                      d={d}
                      className={classNames}
                      aria-hidden="true"
                    />
                  ))}
                </React.Fragment>
              );
            })}
          </g>

          <g className="schema-flow-nodes">
            {layout.nodes.map((node, nodeIdx) => {
              const targetTab = resolveNodeTargetTab(node, availableTabs, onSelectTab);
              const isClickable = Boolean(targetTab && onSelectTab);
              const isHovered = hoveredNodeId === node.id;
              const isDimmed = connectedState ? !connectedState.nodeIds.has(node.id) : false;
              const isEntering = enteringIds.has(node.id);
              const roughNode = roughNodeById.get(node.id);
              const toneClass = node.hasExplicitTone
                ? `schema-flow-node-tone-${node.tone}`
                : 'schema-flow-node-tone-default';
              const colorClass = node.hasExplicitColor
                ? `schema-flow-color-${node.color}`
                : 'schema-flow-color-default';
              const stateClass = node.state ? `schema-flow-state-${node.state}` : '';

              const labelLines = node.labelLines;
              const sublabelLines = node.sublabelLines;
              const textBlockH =
                labelLines.length * LABEL_LINE_HEIGHT +
                (sublabelLines.length > 0
                  ? LABEL_SUBLABEL_GAP + sublabelLines.length * SUBLABEL_LINE_HEIGHT
                  : 0);
              const textStartY = node.y + (node.height - textBlockH) / 2;
              const textCenterX = node.cx + (node.shape === 'rect' && !roughNode ? 1.5 : 0);

              const tabLabel = targetTab ? availableTabs?.get(targetTab) ?? targetTab : null;
              const tooltipParts = [
                node.label,
                node.sublabel ?? null,
                tabLabel ? t.cards.flowSwitchTabHint(tabLabel) : null,
              ].filter(Boolean);

              const handleActivate = () => {
                if (targetTab && onSelectTab) {
                  onSelectTab(targetTab);
                }
              };

              const groupClass = [
                'schema-flow-node',
                toneClass,
                colorClass,
                stateClass,
                `schema-flow-shape-${node.shape}`,
                node.hasExplicitColor ? 'has-explicit-color' : '',
                isClickable ? 'is-clickable' : '',
                isHovered ? 'is-hovered' : '',
                isDimmed ? 'is-dimmed' : '',
                isEntering ? 'is-entering' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const boxClass = roughNode
                ? 'schema-flow-node-box is-rough-backed'
                : 'schema-flow-node-box';

              return (
                <g
                  key={node.id}
                  className={groupClass}
                  data-testid="schema-flow-node"
                  data-node-id={node.id}
                  data-tone={node.hasExplicitTone ? node.tone : 'default'}
                  data-clickable={isClickable ? 'true' : 'false'}
                  data-target-tab={targetTab ?? undefined}
                  data-shape={node.shape}
                  data-color={node.color}
                  data-state={node.state ?? undefined}
                  data-entering={isEntering ? 'true' : 'false'}
                  style={
                    isEntering
                      ? ({
                          '--ph-flow-enter-delay': `${Math.min(nodeIdx * 24, 320)}ms`,
                        } as React.CSSProperties)
                      : undefined
                  }
                  role={isClickable ? 'button' : undefined}
                  tabIndex={isClickable ? 0 : undefined}
                  aria-label={
                    isClickable && tabLabel
                      ? `${node.label} — ${t.cards.flowSwitchTabHint(tabLabel)}`
                      : undefined
                  }
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() =>
                    setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                  }
                  onFocus={() => setHoveredNodeId(node.id)}
                  onBlur={() =>
                    setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                  }
                  onPointerDown={isClickable ? (e) => e.stopPropagation() : undefined}
                  onClick={
                    isClickable
                      ? (e) => {
                          e.stopPropagation();
                          handleActivate();
                        }
                      : undefined
                  }
                  onKeyDown={
                    isClickable
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleActivate();
                          }
                        }
                      : undefined
                  }
                >
                  <title>{tooltipParts.join(' · ')}</title>
                  {node.shape === 'ellipse' ? (
                    <ellipse
                      className={boxClass}
                      cx={node.cx}
                      cy={node.cy}
                      rx={node.width / 2}
                      ry={node.height / 2}
                    />
                  ) : node.shape === 'diamond' ? (
                    <polygon className={boxClass} points={buildDiamondPolygonPoints(node)} />
                  ) : (
                    <rect
                      className={boxClass}
                      x={node.x}
                      y={node.y}
                      width={node.width}
                      height={node.height}
                      rx={8}
                      ry={8}
                    />
                  )}
                  {roughNode && (
                    <>
                      {roughNode.fillPaths.map((d, idx) => (
                        <path
                          key={`nf-${idx}`}
                          d={d}
                          className={`schema-flow-node-rough-fill ${node.hasExplicitColor ? '' : 'is-card-tint'}`}
                          style={{ pointerEvents: 'none' }}
                        />
                      ))}
                      {roughNode.strokePaths.map((d, idx) => (
                        <path
                          key={`ns-${idx}`}
                          d={d}
                          className="schema-flow-node-rough-stroke"
                          style={{
                            strokeWidth: effectiveStyle === 'hand' ? 1.4 : 1.3,
                            pointerEvents: 'none',
                          }}
                        />
                      ))}
                    </>
                  )}
                  {node.shape === 'rect' && (
                    <rect
                      className="schema-flow-node-accent"
                      x={node.x + 1}
                      y={node.y + 5}
                      width={3}
                      height={Math.max(8, node.height - 10)}
                      rx={1.5}
                      style={{ pointerEvents: 'none' }}
                    />
                  )}
                  {isClickable && (
                    <circle
                      className="schema-flow-node-tab-cue"
                      cx={node.x + node.width - 8}
                      cy={node.y + 8}
                      r={2.5}
                      aria-hidden="true"
                    />
                  )}
                  <text
                    className="schema-flow-node-label"
                    x={textCenterX}
                    textAnchor="middle"
                    style={{ pointerEvents: 'none' }}
                  >
                    {labelLines.map((line, idx) => (
                      <tspan
                        key={idx}
                        x={textCenterX}
                        y={textStartY + idx * LABEL_LINE_HEIGHT + 12}
                      >
                        {line}
                      </tspan>
                    ))}
                  </text>
                  {sublabelLines.length > 0 && (
                    <text
                      className="schema-flow-node-sublabel"
                      x={textCenterX}
                      textAnchor="middle"
                      style={{ pointerEvents: 'none' }}
                    >
                      {sublabelLines.map((line, idx) => (
                        <tspan
                          key={idx}
                          x={textCenterX}
                          y={
                            textStartY +
                            labelLines.length * LABEL_LINE_HEIGHT +
                            LABEL_SUBLABEL_GAP +
                            idx * SUBLABEL_LINE_HEIGHT +
                            10.5
                          }
                        >
                          {line}
                        </tspan>
                      ))}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          <g className="schema-flow-edge-labels">
            {layout.edges.map((edge) => {
              if (!edge.label || !edge.labelPos) return null;
              const toneKey = resolveEdgeTone(edge);
              const pillW = Math.max(28, edge.labelWidth ?? 44);
              const pillH = 18;
              const isHighlighted = connectedState ? connectedState.edgeIds.has(edge.id) : false;
              const isDimmed = connectedState ? !isHighlighted : false;
              const cls = [
                'schema-flow-edge-label-group',
                `is-tone-${toneKey}`,
                edge.color && edge.color !== 'default' ? `is-colored schema-flow-color-${edge.color}` : '',
                isHighlighted ? 'is-highlighted' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <g
                  key={`${edge.id}-lbl`}
                  className={cls}
                  data-testid="schema-flow-edge-label"
                  data-from={edge.from}
                  data-to={edge.to}
                >
                  <rect
                    className="schema-flow-edge-label-bg"
                    x={edge.labelPos.x - pillW / 2}
                    y={edge.labelPos.y - pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={9}
                    ry={9}
                  />
                  <text
                    className="schema-flow-edge-label-text"
                    x={edge.labelPos.x}
                    y={edge.labelPos.y + 3.5}
                    textAnchor="middle"
                  >
                    {edge.label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
};
