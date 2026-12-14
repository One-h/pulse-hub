import {
  widgetSchemaHelpers,
  type FlowBlock,
  type SchemaBlock,
  type SketchBlock,
  type SketchStyle,
} from '@features/widgets';
import type { RichArtifactStepSnapshot } from '@contracts';
import { getCurrentLocale, getDictionary } from '@shared/i18n';
import {
  DEFAULT_VIDEO_FPS,
  type GraphVideoExtension,
  type GraphVideoSpeed,
} from '../graphVideo/types';
import { clamp01, easeInOutCubic, lerp } from '../graphVideo/motion';
import {
  DEFAULT_RICH_DOC_WIDTH,
  DEFAULT_RICH_VIDEO_END_FREEZE_MS,
  type PlanRichVideoOptions,
  type RichCameraState,
  type RichDocumentLayout,
  type RichFocusBounds,
  type RichLayoutBlockBox,
  type RichShapeWorldBounds,
  type RichVideoKeyframe,
  type RichVideoPlan,
  type RichVideoScheduledFrame,
} from './types';

const BASE_HOLD_MS = 820;
const SKETCH_HOLD_MS = 1080;
const BASE_TRANSITION_MS = 480;
const SKETCH_TRANSITION_MS = 680;
const DOC_PADDING_X = 16;
const DOC_PADDING_TOP = 14;
const DOC_PADDING_BOTTOM = 14;
const BLOCK_GAP = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function buildRichVideoFilename(
  artifactId: string,
  extension: GraphVideoExtension,
): string {
  const cleaned = artifactId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  const base = (cleaned || 'rich-artifact').slice(0, 72).replace(/-+$/g, '') || 'rich-artifact';
  const stem = base.endsWith('-replay') ? base : `${base}-replay`;
  return `${stem}.${extension}`;
}

function estimateWrappedLineCount(text: string, availWidth: number, fontSize: number): number {
  const clean = text.trim();
  if (!clean) return 0;
  const approxCharW = fontSize * 0.62;
  const charsPerLine = Math.max(12, Math.floor(availWidth / approxCharW));
  let lines = 0;
  for (const para of clean.split(/\r?\n/)) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines += 0.5;
    } else {
      lines += Math.max(1, Math.ceil(trimmed.length / charsPerLine));
    }
  }
  return Math.max(1, Math.ceil(lines));
}

function layoutSingleBlock(
  rawBlock: SchemaBlock,
  x: number,
  y: number,
  w: number,
  blockBoundsById: Record<string, RichFocusBounds>,
  shapeBoundsById: Record<string, RichFocusBounds>,
  depth = 0,
): RichLayoutBlockBox | null {
  if (!isRecord(rawBlock) || typeof rawBlock.type !== 'string' || depth > 5) {
    return null;
  }

  const blockId =
    typeof rawBlock.id === 'string' && rawBlock.id.trim().length > 0 ? rawBlock.id.trim() : null;
  const effectiveType: SchemaBlock['type'] =
    (rawBlock.type as string) === 'diagram' ? 'flow' : rawBlock.type;
  let h = 44;
  let children: RichLayoutBlockBox[] | undefined;
  let sketchShapes: RichShapeWorldBounds[] | undefined;

  switch (effectiveType) {
    case 'kpi':
      h = typeof rawBlock.hint === 'string' && rawBlock.hint.trim() ? 66 : 56;
      break;
    case 'progress':
      h = 42;
      break;
    case 'sparkline':
      h = 72;
      break;
    case 'bar_chart': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const headerH = typeof rawBlock.label === 'string' && rawBlock.label.trim() ? 18 : 6;
      h = headerH + Math.max(1, Math.min(8, items.length)) * 22 + 12;
      break;
    }
    case 'status_grid': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const cols = Math.max(
        1,
        Math.min(4, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)),
      );
      const rows = Math.max(1, Math.ceil(items.length / cols));
      h = rows * 28 + Math.max(0, rows - 1) * 6 + 4;
      break;
    }
    case 'table': {
      const rows = Array.isArray(rawBlock.rows) ? rawBlock.rows : [];
      const labelH = typeof rawBlock.label === 'string' && rawBlock.label.trim() ? 18 : 0;
      const visibleRows = Math.max(1, Math.min(10, rows.length));
      h = labelH + 24 + visibleRows * 22 + 6;
      break;
    }
    case 'checklist': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      h = 24 + Math.max(1, Math.min(10, items.length)) * 20 + 8;
      break;
    }
    case 'timeline': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      h = 14 + Math.max(1, Math.min(10, items.length)) * 26 + 6;
      break;
    }
    case 'log': {
      const entries = Array.isArray(rawBlock.entries) ? rawBlock.entries : [];
      h = 16 + Math.max(1, Math.min(10, entries.length)) * 16 + 8;
      break;
    }
    case 'callout': {
      const detail = widgetSchemaHelpers.normalizeCalloutBlock(rawBlock)?.detail ?? '';
      const lines = detail ? estimateWrappedLineCount(detail, w - 28, 11.5) : 0;
      h = 30 + lines * 16;
      break;
    }
    case 'flow': {
      const flow = widgetSchemaHelpers.normalizeFlowBlock(rawBlock);
      const flowLayout = widgetSchemaHelpers.computeFlowLayout(flow);
      if (flowLayout.nodes.length === 0 || flowLayout.width <= 0 || flowLayout.height <= 0) {
        h = 54;
        break;
      }
      const headerOffset = 8 + (flowLayout.label ? 17 : 0);
      const stageW = Math.max(80, w - 20);
      const scale = stageW / flowLayout.width;
      const stageH = Math.round(flowLayout.height * scale);
      const stageY = y + headerOffset + 2;
      h = headerOffset + 2 + stageH + 10;

      sketchShapes = flowLayout.nodes.map((n) => {
        const worldMinY = stageY + Math.max(0, n.y) * scale;
        const worldMaxY = stageY + Math.min(flowLayout.height, Math.max(n.y + 18, n.y + n.height)) * scale;
        shapeBoundsById[n.id] = { minY: worldMinY, maxY: worldMaxY };
        return { shapeId: n.id, minY: worldMinY, maxY: worldMaxY };
      });
      break;
    }
    case 'markdown': {
      const content = typeof rawBlock.content === 'string' ? rawBlock.content : '';
      const lines = Math.min(18, Math.max(1, estimateWrappedLineCount(content, w - 8, 12)));
      h = lines * 17 + 10;
      break;
    }
    case 'image':
    case 'media_compare':
      h = 84;
      break;
    case 'sketch': {
      const sketch = widgetSchemaHelpers.normalizeSketchBlock(rawBlock);
      const headerOffset = 8 + (sketch.title ? 17 : 0) + (sketch.subtitle ? 15 : 0);
      const stageW = Math.max(80, w - 20);
      const scale = stageW / sketch.width;
      const stageH = Math.round(sketch.height * scale);
      const stageY = y + headerOffset + 2;
      h = headerOffset + 2 + stageH + 10;

      const boxById = new Map<string, ReturnType<typeof widgetSchemaHelpers.resolveShapeBox>>();
      for (const s of sketch.shapes) {
        if (s.kind !== 'line' && s.kind !== 'arrow') {
          boxById.set(s.id, widgetSchemaHelpers.resolveShapeBox(s, sketch.width));
        }
      }

      sketchShapes = sketch.shapes.map((s) => {
        let localMinY = s.y;
        let localMaxY = s.y + Math.max(24, s.h);
        if (s.kind === 'rect' || s.kind === 'ellipse' || s.kind === 'text' || s.kind === 'polygon') {
          const box = boxById.get(s.id) ?? widgetSchemaHelpers.resolveShapeBox(s, sketch.width);
          localMinY = box.y;
          localMaxY = box.y + box.h;
        } else if (s.points.length > 0) {
          const ys = s.points.map((p) => p[1]);
          localMinY = Math.min(...ys);
          localMaxY = Math.max(...ys);
        } else if (s.from || s.to) {
          const fb = s.from ? boxById.get(s.from) : undefined;
          const tb = s.to ? boxById.get(s.to) : undefined;
          const ys = [fb?.cy, tb?.cy].filter((v): v is number => typeof v === 'number');
          if (ys.length > 0) {
            localMinY = Math.min(...ys);
            localMaxY = Math.max(...ys);
          }
        }
        const worldMinY = stageY + Math.max(0, localMinY) * scale;
        const worldMaxY = stageY + Math.min(sketch.height, Math.max(localMinY + 18, localMaxY)) * scale;
        shapeBoundsById[s.id] = { minY: worldMinY, maxY: worldMaxY };
        return { shapeId: s.id, minY: worldMinY, maxY: worldMaxY };
      });
      break;
    }
    case 'row':
    case 'grid': {
      const rawChildren = Array.isArray(rawBlock.children)
        ? (rawBlock.children as SchemaBlock[])
        : Array.isArray(rawBlock.blocks)
          ? (rawBlock.blocks as SchemaBlock[])
          : [];
      if (rawChildren.length === 0) return null;
      const cols =
        rawBlock.type === 'grid'
          ? Math.max(
              1,
              Math.min(4, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)),
            )
          : Math.max(1, Math.min(rawChildren.length, 4));
      const gap = 8;
      const cellW = (w - (cols - 1) * gap) / cols;
      const rowCount = Math.ceil(rawChildren.length / cols);
      children = [];
      let curY = y;
      for (let r = 0; r < rowCount; r += 1) {
        let rowH = 0;
        for (let c = 0; c < cols; c += 1) {
          const child = rawChildren[r * cols + c];
          if (!child) continue;
          const laidOut = layoutSingleBlock(
            child,
            x + c * (cellW + gap),
            curY,
            cellW,
            blockBoundsById,
            shapeBoundsById,
            depth + 1,
          );
          if (laidOut) {
            children.push(laidOut);
            rowH = Math.max(rowH, laidOut.h);
          }
        }
        if (rowH > 0) {
          curY += rowH + (r < rowCount - 1 ? gap : 0);
        }
      }
      h = Math.max(24, curY - y);
      break;
    }
    case 'tabs': {
      const tabs = Array.isArray(rawBlock.tabs)
        ? (rawBlock.tabs as unknown[]).filter(isRecord)
        : [];
      if (tabs.length === 0) return null;
      const defaultTabId = typeof rawBlock.defaultTab === 'string' ? rawBlock.defaultTab : null;
      const activeTab =
        (defaultTabId ? tabs.find((t) => t.id === defaultTabId) : undefined) ?? tabs[0];
      const tabBlocks = Array.isArray(activeTab?.blocks)
        ? (activeTab.blocks as SchemaBlock[])
        : [];
      children = [];
      let curY = y + 28;
      for (const child of tabBlocks) {
        const laidOut = layoutSingleBlock(
          child,
          x,
          curY,
          w,
          blockBoundsById,
          shapeBoundsById,
          depth + 1,
        );
        if (laidOut) {
          children.push(laidOut);
          curY += laidOut.h + BLOCK_GAP;
        }
      }
      h = Math.max(44, curY - y - (children.length > 0 ? BLOCK_GAP : 0) + 6);
      break;
    }
    default:
      h = 40;
      break;
  }

  if (blockId) {
    blockBoundsById[blockId] = { minY: y, maxY: y + h };
  }

  return {
    id: blockId,
    type: effectiveType,
    x,
    y,
    w,
    h,
    block: rawBlock,
    children,
    sketchShapes,
  };
}

/**
 * Compute deterministic vertical world layout for a `rich` card state.
 */
export function layoutRichDocument(
  state: Record<string, unknown>,
  docWidth: number = DEFAULT_RICH_DOC_WIDTH,
): RichDocumentLayout {
  const subtitle = typeof state.subtitle === 'string' && state.subtitle.trim() ? state.subtitle : null;
  const footer = typeof state.footer === 'string' && state.footer.trim() ? state.footer : null;
  const headerHeight = DOC_PADDING_TOP + (subtitle ? 40 : 24) + 8;
  const footerHeight = footer ? 28 : DOC_PADDING_BOTTOM;

  const rawBlocks = Array.isArray(state.blocks) ? (state.blocks as SchemaBlock[]) : [];
  const innerW = Math.max(200, docWidth - DOC_PADDING_X * 2);
  const blockBoundsById: Record<string, RichFocusBounds> = {};
  const shapeBoundsById: Record<string, RichFocusBounds> = {};
  const blocks: RichLayoutBlockBox[] = [];

  let curY = headerHeight;
  for (const blk of rawBlocks) {
    const laidOut = layoutSingleBlock(
      blk,
      DOC_PADDING_X,
      curY,
      innerW,
      blockBoundsById,
      shapeBoundsById,
      0,
    );
    if (laidOut) {
      blocks.push(laidOut);
      curY += laidOut.h + BLOCK_GAP;
    }
  }

  if (blocks.length > 0) {
    curY -= BLOCK_GAP;
  }

  const totalHeight = Math.max(headerHeight + 60, curY + footerHeight);

  return {
    docWidth,
    headerHeight,
    footerHeight,
    totalHeight,
    blocks,
    blockBoundsById,
    shapeBoundsById,
  };
}

/**
 * Determine the vertical focus region `[minY, maxY]` for a keyframe based on newly added/changed
 * `sketch` shapes first, then newly added/changed blocks, falling back to document tail.
 */
export function computeRichFocusBounds(
  layout: RichDocumentLayout,
  addedBlockIds: readonly string[],
  addedShapeIds: readonly string[],
): RichFocusBounds {
  const shapeBounds = addedShapeIds
    .map((id) => layout.shapeBoundsById[id])
    .filter((b): b is RichFocusBounds => Boolean(b));
  if (shapeBounds.length > 0) {
    return {
      minY: Math.min(...shapeBounds.map((b) => b.minY)),
      maxY: Math.max(...shapeBounds.map((b) => b.maxY)),
    };
  }

  const blockBounds = addedBlockIds
    .map((id) => layout.blockBoundsById[id])
    .filter((b): b is RichFocusBounds => Boolean(b));
  if (blockBounds.length > 0) {
    return {
      minY: Math.min(...blockBounds.map((b) => b.minY)),
      maxY: Math.max(...blockBounds.map((b) => b.maxY)),
    };
  }

  if (layout.blocks.length > 0) {
    const last = layout.blocks[layout.blocks.length - 1];
    return { minY: last.y, maxY: last.y + last.h };
  }

  return { minY: 0, maxY: Math.min(layout.totalHeight, 240) };
}

/**
 * Compute target vertical auto-camera `{ scale, scrollY }` so newly added content is centered
 * cleanly in the video stage without overflowing document bounds.
 */
export function computeRichCameraTarget(
  layout: RichDocumentLayout,
  focusBounds: RichFocusBounds,
  stageWidth: number,
  stageHeight: number,
): RichCameraState {
  const safeW = Math.max(240, stageWidth);
  const safeH = Math.max(140, stageHeight);
  const scale = Math.min(1.06, Math.max(0.55, (safeW - 44) / Math.max(240, layout.docWidth)));
  const visibleDocH = safeH / scale;

  if (layout.totalHeight <= visibleDocH) {
    return {
      scale,
      scrollY: -(visibleDocH - layout.totalHeight) / 2,
    };
  }

  const maxScrollY = Math.max(0, layout.totalHeight - visibleDocH);
  const focusCenterY = (focusBounds.minY + focusBounds.maxY) / 2;
  const rawScrollY = focusCenterY - visibleDocH * 0.5;
  const clampedScrollY = Math.max(0, Math.min(maxScrollY, rawScrollY));

  return {
    scale,
    scrollY: clampedScrollY,
  };
}

export function interpolateRichCamera(
  prevCamera: RichCameraState,
  targetCamera: RichCameraState,
  t: number,
): RichCameraState {
  const eased = easeInOutCubic(clamp01(t));
  return {
    scale: lerp(prevCamera.scale, targetCamera.scale, eased),
    scrollY: lerp(prevCamera.scrollY, targetCamera.scrollY, eased),
  };
}

/**
 * Synthesize progressive step snapshots for a standalone `sketch` block when no multi-step
 * history exists yet, enabling smooth shape-by-shape stroke draw-in & camera follow export.
 */
export function synthesizeSketchVideoSnapshots(
  block: SketchBlock,
  options: {
    artifactId?: string;
    widgetId?: string;
    title?: string;
    styleOverride?: SketchStyle;
    notePrefix?: string;
  } = {},
): RichArtifactStepSnapshot[] {
  const normalized = widgetSchemaHelpers.normalizeSketchBlock(block);
  const effectiveStyle = options.styleOverride ?? normalized.style;
  const totalShapes = normalized.shapes.length;
  const artifactId = options.artifactId ?? block.id ?? 'sketch-board';
  const widgetId = options.widgetId ?? `com.pulsehub.artifact.${artifactId}`;
  const title = options.title ?? normalized.title ?? 'Sketch';

  if (totalShapes === 0) {
    return [];
  }

  const beatCount = totalShapes <= 2 ? totalShapes : Math.min(4, Math.ceil(totalShapes / 2));
  const chunkSize = Math.ceil(totalShapes / beatCount);
  const snapshots: RichArtifactStepSnapshot[] = [];
  const baseTs = Date.now();

  for (let i = 0; i < beatCount; i += 1) {
    const endCount = Math.min(totalShapes, (i + 1) * chunkSize);
    const prevCount = i * chunkSize;
    const stepShapes = normalized.shapes.slice(0, endCount);
    const addedShapeIds = normalized.shapes.slice(prevCount, endCount).map((s) => s.id);
    const seq = i + 1;
    snapshots.push({
      artifactId,
      widgetId,
      seq,
      ts: baseTs + i * 600,
      note: options.notePrefix ? `${options.notePrefix} (${seq}/${beatCount})` : null,
      addedBlockIds: i === 0 ? [block.id ?? 'sketch-1'] : [],
      addedShapeIds,
      state: {
        title,
        blocks: [
          {
            ...block,
            id: block.id ?? 'sketch-1',
            style: effectiveStyle,
            shapes: stepShapes,
          },
        ],
      },
    });
  }

  return snapshots;
}

/**
 * Synthesize progressive step snapshots for a standalone `flow` / `diagram` block
 * when no multi-step history exists yet, revealing nodes and connecting edges beat by beat.
 */
export function synthesizeFlowVideoSnapshots(
  block: FlowBlock,
  options: {
    artifactId?: string;
    widgetId?: string;
    title?: string;
    styleOverride?: SketchStyle;
    notePrefix?: string;
  } = {},
): RichArtifactStepSnapshot[] {
  const normalized = widgetSchemaHelpers.normalizeFlowBlock(block);
  const effectiveStyle = options.styleOverride ?? normalized.style ?? 'clean';
  const totalNodes = normalized.nodes.length;
  const artifactId = options.artifactId ?? block.id ?? 'flow-board';
  const widgetId = options.widgetId ?? `com.pulsehub.artifact.${artifactId}`;
  const title = options.title ?? normalized.label ?? 'Flow';

  if (totalNodes === 0) {
    return [];
  }

  const beatCount = totalNodes <= 2 ? totalNodes : Math.min(4, Math.ceil(totalNodes / 2));
  const chunkSize = Math.ceil(totalNodes / beatCount);
  const snapshots: RichArtifactStepSnapshot[] = [];
  const baseTs = Date.now();

  for (let i = 0; i < beatCount; i += 1) {
    const endCount = Math.min(totalNodes, (i + 1) * chunkSize);
    const prevCount = i * chunkSize;
    const stepNodes = normalized.nodes.slice(0, endCount);
    const activeNodeIds = new Set(stepNodes.map((n) => n.id));
    const stepEdges = normalized.edges.filter(
      (e) => activeNodeIds.has(e.from) && activeNodeIds.has(e.to),
    );
    const addedShapeIds = normalized.nodes.slice(prevCount, endCount).map((n) => n.id);
    const seq = i + 1;
    snapshots.push({
      artifactId,
      widgetId,
      seq,
      ts: baseTs + i * 600,
      note: options.notePrefix ? `${options.notePrefix} (${seq}/${beatCount})` : null,
      addedBlockIds: i === 0 ? [block.id ?? 'flow-1'] : [],
      addedShapeIds,
      state: {
        title,
        blocks: [
          {
            ...block,
            type: 'flow',
            id: block.id ?? 'flow-1',
            style: effectiveStyle,
            direction: normalized.direction,
            groups: normalized.groups,
            nodes: stepNodes,
            edges: stepEdges,
          },
        ],
      },
    });
  }

  return snapshots;
}

/**
 * Plan deterministic video keyframes for a `rich` / `sketch` evolution sequence (`Step 1 -> N`).
 */
export function planRichVideoKeyframes(
  snapshots: readonly RichArtifactStepSnapshot[],
  options: PlanRichVideoOptions = {},
): RichVideoPlan {
  const locale = options.locale ?? getCurrentLocale();
  const dict = getDictionary(locale).richReplay;
  const speed: GraphVideoSpeed =
    options.speed === 1.5 || options.speed === 2 ? options.speed : 1;
  const docWidth = options.docWidth ?? DEFAULT_RICH_DOC_WIDTH;
  const endFreezeMs = options.endFreezeMs ?? DEFAULT_RICH_VIDEO_END_FREEZE_MS;

  if (snapshots.length === 0) {
    return {
      artifactId: options.artifactId ?? 'rich-artifact',
      title: options.title ?? 'Rich Brief',
      totalSteps: 0,
      speed,
      docWidth,
      keyframes: [],
      totalDurationMs: 0,
    };
  }

  const ordered = snapshots.slice().sort((a, b) => a.seq - b.seq);
  const artifactId = options.artifactId?.trim() || ordered[0].artifactId || 'rich-artifact';
  const rawLatestState = ordered[ordered.length - 1].state;
  const latestState =
    rawLatestState && typeof rawLatestState === 'object' && !Array.isArray(rawLatestState)
      ? (rawLatestState as Record<string, unknown>)
      : {};
  const fallbackTitle =
    typeof latestState.title === 'string' && latestState.title.trim()
      ? latestState.title.trim()
      : artifactId;
  const title = options.title?.trim() || fallbackTitle;
  const totalSteps = ordered.length;

  const keyframes: RichVideoKeyframe[] = [];
  let totalDurationMs = 0;

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const snap = ordered[idx];
    const isFinal = idx === ordered.length - 1;
    const snapState =
      snap.state && typeof snap.state === 'object' && !Array.isArray(snap.state)
        ? (snap.state as Record<string, unknown>)
        : {};
    const addedBlockIds = snap.addedBlockIds ?? [];
    const addedShapeIds = snap.addedShapeIds ?? [];
    const layout = layoutRichDocument(snapState, docWidth);
    const focusBounds = computeRichFocusBounds(layout, addedBlockIds, addedShapeIds);
    const hasSketchAnimation = addedShapeIds.length > 0;
    const rawTransitionMs = hasSketchAnimation ? SKETCH_TRANSITION_MS : BASE_TRANSITION_MS;
    const rawHoldMs = hasSketchAnimation ? SKETCH_HOLD_MS : BASE_HOLD_MS;

    const transitionMs = Math.max(240, Math.round(rawTransitionMs / speed));
    const baseHold = Math.max(transitionMs + 140, Math.round(rawHoldMs / speed));
    const holdMs = isFinal
      ? Math.max(baseHold, transitionMs + Math.round(endFreezeMs / (speed === 2 ? 1.25 : 1)))
      : baseHold;

    const caption =
      snap.note?.trim() || dict.defaultStepNote(idx + 1);

    keyframes.push({
      index: idx,
      stepSeq: idx + 1,
      totalSteps,
      ts: snap.ts,
      caption,
      state: snapState,
      addedBlockIds,
      addedShapeIds,
      layout,
      focusBounds,
      holdMs,
      transitionMs,
    });
    totalDurationMs += holdMs;
  }

  return {
    artifactId,
    title,
    totalSteps,
    speed,
    docWidth,
    keyframes,
    totalDurationMs,
  };
}

/**
 * Build discrete 30 FPS video frame schedule for a `RichVideoPlan`.
 */
export function buildRichVideoFrameSchedule(
  plan: RichVideoPlan,
  fps: number = DEFAULT_VIDEO_FPS,
  timingScale = 1,
): RichVideoScheduledFrame[] {
  if (plan.keyframes.length === 0) return [];

  const clampedFps = Math.max(12, Math.min(60, Math.round(fps)));
  const frameIntervalMs = 1000 / clampedFps;
  const durationUs = Math.round(1_000_000 / clampedFps);
  const scale = typeof timingScale === 'number' && timingScale > 0 ? timingScale : 1;

  const draft: Omit<RichVideoScheduledFrame, 'frameIndex' | 'totalFrames' | 'timestampUs'>[] = [];
  let prevRatio = 0;

  for (let kfIdx = 0; kfIdx < plan.keyframes.length; kfIdx += 1) {
    const kf = plan.keyframes[kfIdx];
    const isFinalKeyframe = kfIdx === plan.keyframes.length - 1;
    const scaledHoldMs = Math.max(frameIntervalMs, Math.round(kf.holdMs * scale));
    const scaledTransitionMs = Math.min(
      scaledHoldMs,
      Math.max(frameIntervalMs, Math.round(kf.transitionMs * scale)),
    );

    const transFrames = Math.max(2, Math.round(scaledTransitionMs / frameIntervalMs));
    const totalKfFrames = Math.max(transFrames, Math.round(scaledHoldMs / frameIntervalMs));
    const holdFrames = Math.max(
      isFinalKeyframe ? Math.max(6, Math.round(clampedFps * 0.5)) : 1,
      totalKfFrames - transFrames,
    );

    for (let f = 1; f <= transFrames; f += 1) {
      draft.push({
        keyframeIndex: kfIdx,
        stepSeq: kf.stepSeq,
        durationUs,
        transitionProgress: f / transFrames,
        holdProgress: 0,
        prevProgressRatio: prevRatio,
        isFinalKeyframe,
      });
    }

    for (let h = 1; h <= holdFrames; h += 1) {
      draft.push({
        keyframeIndex: kfIdx,
        stepSeq: kf.stepSeq,
        durationUs,
        transitionProgress: 1,
        holdProgress: h / holdFrames,
        prevProgressRatio: prevRatio,
        isFinalKeyframe,
      });
    }

    prevRatio = plan.totalSteps > 0 ? Math.min(1, kf.stepSeq / plan.totalSteps) : 1;
  }

  const totalFrames = draft.length;
  return draft.map((entry, idx) => ({
    ...entry,
    frameIndex: idx,
    totalFrames,
    timestampUs: idx * durationUs,
  }));
}
