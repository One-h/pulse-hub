import type {
  AcpSessionCardRecord,
  AcpSessionStatus,
  CanvasInfo,
  CanvasLayoutItem,
  WidgetArtifactKind,
  WorkspaceSearchHit,
  WorkspaceSearchMatchRange,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import {
  getCurrentLocale,
  getDictionary,
  resolveCanvasDisplayName,
  resolveWidgetName,
  type ResolvedLocale,
} from '@shared/i18n';
import { THEME_LIST, type ThemeId } from '@shared/theme/tokens';
import { getRendererCategoryLabel } from '@shared/i18n/uiCopy';
import { extractCwdName, getAcpEngineMeta } from '../../../canvas-runtime/acpSessionTimeline'; // TODO(#378)
import {
  getArtifactKindBadgeLabel,
  isArchivedArtifact,
} from '../../../canvas-runtime/artifactDeliverables'; // TODO(#378)
import type { AutoLayoutStrategy } from '../../../canvas-runtime/AutoLayout'; // TODO(#378)
import {
  getNewAcpSessionShortcutHint,
  isEditableTarget,
  type ShortcutKeyLike,
} from '../../../canvas-runtime/canvasShortcuts'; // TODO(#378)
import { isArtifactWidgetId, resolveArtifactDisplayTitle } from '../../../canvas-runtime/offscreenArtifactLocate'; // TODO(#378)
import type { CommandPaletteGroupId } from '@shared/i18n/types/commandPalette';
import type { SettingsTab } from '../../../components/SettingsModal'; // TODO(#378)

export type { CommandPaletteGroupId };

export const COMMAND_PALETTE_SEARCH_GROUP_ORDER: readonly CommandPaletteGroupId[] = [
  'canvases',
  'sessions',
  'artifacts',
  'widgets',
  'actions',
];

export const COMMAND_PALETTE_EMPTY_GROUP_ORDER: readonly CommandPaletteGroupId[] = [
  'actions',
  'canvases',
  'sessions',
  'artifacts',
  'widgets',
];

export type CommandPaletteQuickActionId =
  | 'fit-to-view'
  | 'reset-viewport'
  | 'auto-layout-grid'
  | 'auto-layout-masonry'
  | 'auto-layout-focus'
  | 'new-acp-session'
  | 'toggle-agent-drawer'
  | 'new-canvas'
  | 'open-settings-appearance'
  | 'open-settings-agent'
  | 'open-settings-notifications'
  | 'open-settings-updates'
  | 'open-settings-desktop'
  | 'open-settings-examples'
  | 'cycle-theme'
  | `select-theme:${ThemeId}`
  | 'open-notifications'
  | 'open-hitl-inbox'
  | 'toggle-minimap';

export type CommandPaletteItemPayload =
  | { kind: 'canvas'; canvasId: string }
  | {
      kind: 'session';
      sessionId: string;
      canvasId: string;
      archived: boolean;
      status: AcpSessionStatus;
    }
  | {
      kind: 'artifact';
      widgetId: string;
      canvasId: string;
      artifactKind: WidgetArtifactKind;
      layout: CanvasLayoutItem | null;
      archived?: boolean;
      collapsed?: boolean;
    }
  | {
      kind: 'widget';
      widgetId: string;
      canvasId: string | null;
      layout: CanvasLayoutItem | null;
    }
  | {
      kind: 'action';
      actionId: CommandPaletteQuickActionId;
      layoutStrategy?: AutoLayoutStrategy;
      settingsTab?: SettingsTab;
      themeId?: ThemeId;
    }
  | {
      kind: 'contentMatch';
      hit: WorkspaceSearchHit;
    };

export type CommandPaletteStatusTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted';

export interface CommandPaletteItem {
  id: string;
  group: CommandPaletteGroupId;
  title: string;
  subtitle?: string;
  /** Optional body/conversation excerpt for full-text search hits (rendered up to 2 lines). */
  snippet?: string;
  /** UTF-16 code unit highlight intervals within `snippet` (rendered via `<mark>`). */
  matchRanges?: readonly WorkspaceSearchMatchRange[];
  badge?: string;
  badgeTone?: CommandPaletteStatusTone;
  secondaryBadge?: string;
  shortcutHint?: string;
  /** Additional user-visible developer metadata (rendered ONLY when developerMode === true). */
  devMeta?: string;
  /** Whether item supports secondary Cmd/Ctrl+Enter action (e.g. open Focus view). */
  supportsSecondaryAction?: boolean;
  secondaryActionLabel?: string;
  /** Shown when query is empty (high-frequency quick actions + current canvas active items). */
  featuredOnEmpty: boolean;
  /** Priority boost used for deterministic tie-breaking (higher comes first). */
  priority: number;
  /** Searchable user-facing keywords (bilingual / pinyin / aliases). */
  keywords: readonly string[];
  /** Additional technical identifiers searchable by power users (never rendered when devMode=false). */
  techKeywords: readonly string[];
  payload: CommandPaletteItemPayload;
}

export interface CommandPaletteSection {
  group: CommandPaletteGroupId;
  items: CommandPaletteItem[];
}

export interface CommandPaletteSearchResult {
  query: string;
  sections: CommandPaletteSection[];
  flatItems: CommandPaletteItem[];
  totalCount: number;
}

export interface CommandPaletteBuildInput {
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  bundles: readonly WidgetBundleDto[];
  /** Optional map of canvasId -> CanvasLayoutItem[] covering non-active canvases as well. */
  layoutsByCanvas?: Readonly<Record<string, readonly CanvasLayoutItem[]>>;
  sessions: readonly AcpSessionCardRecord[];
  activeThemeId: ThemeId;
  acpDrawerOpen: boolean;
  minimapVisible?: boolean;
  unreadNotificationCount: number;
  pendingHitlCount: number;
  developerMode: boolean;
  locale?: ResolvedLocale;
  isMac?: boolean;
}

export interface CommandPaletteShortcutContext {
  target: unknown;
  activeElement: unknown;
  isPaletteOpen: boolean;
  isMac?: boolean;
  hasBlockingConfirmModal?: boolean;
  hasOtherModalOpen?: boolean;
}

export function isMacPlatform(platformOverride?: string): boolean {
  if (typeof platformOverride === 'string') {
    return /mac|iphone|ipad|ipod/i.test(platformOverride);
  }
  if (typeof navigator === 'undefined') {
    return true;
  }
  const navPlatform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    '';
  return /mac|iphone|ipad|ipod/i.test(navPlatform);
}

export function getCommandPaletteShortcutHint(isMac = isMacPlatform()): string {
  return isMac ? '⌘K' : 'Ctrl K';
}

export function getSecondaryActionShortcutHint(isMac = isMacPlatform()): string {
  return isMac ? '⌘↵' : 'Ctrl↵';
}

/**
 * Returns true for `Cmd+K` or `Ctrl+K` (without Alt/Shift or IME composition).
 */
export function isCommandPaletteShortcut(e: ShortcutKeyLike): boolean {
  if (e.isComposing || e.altKey || e.shiftKey) {
    return false;
  }
  if (!e.metaKey && !e.ctrlKey) {
    return false;
  }
  return e.code === 'KeyK' || e.key.toLowerCase() === 'k';
}

/**
 * Determines whether a `Cmd+K` / `Ctrl+K` event should open or toggle the command palette
 * while gracefully avoiding conflicts with confirmation dialogs, form inputs in other modals,
 * and native macOS `Ctrl+K` kill-line inside text inputs.
 */
export function shouldTriggerCommandPaletteShortcut(
  e: ShortcutKeyLike,
  ctx: CommandPaletteShortcutContext,
): boolean {
  if (!isCommandPaletteShortcut(e)) {
    return false;
  }
  // When palette is already open, Cmd/Ctrl+K always toggles it closed (even while its search input is focused).
  if (ctx.isPaletteOpen) {
    return true;
  }
  if (ctx.hasBlockingConfirmModal) {
    return false;
  }
  const editable = isEditableTarget(ctx.target) || isEditableTarget(ctx.activeElement);
  if (!editable) {
    return true;
  }
  const mac = ctx.isMac ?? isMacPlatform();
  // Preserve native macOS Ctrl+K (kill-to-end-of-line) inside editable controls.
  if (mac && e.ctrlKey && !e.metaKey) {
    return false;
  }
  // Do not hijack Cmd/Ctrl+K while actively typing inside another modal dialog's form fields.
  if (ctx.hasOtherModalOpen) {
    return false;
  }
  return true;
}

const WORD_BOUNDARY_RE = /[\s/\\\-_.:·|()[\]{}]/;

/**
 * Pure case-insensitive fuzzy matcher returning a positive relevance score or 0 if no match.
 * Supports exact match > prefix > word-boundary prefix > contiguous substring > ordered subsequence.
 */
export function fuzzyScoreText(rawQuery: string, rawTarget: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 0;
  const target = rawTarget.trim().toLowerCase();
  if (!target) return 0;

  if (target === query) {
    return 140;
  }
  if (target.startsWith(query)) {
    return 118 - Math.min(18, (target.length - query.length) * 0.25);
  }

  const idx = target.indexOf(query);
  if (idx !== -1) {
    const atBoundary = idx > 0 && WORD_BOUNDARY_RE.test(target[idx - 1]);
    const base = atBoundary ? 98 : 80;
    return Math.max(40, base - Math.min(24, idx * 0.45));
  }

  // Ordered subsequence matching requires at least 2 chars (1-char would already match indexOf)
  if (query.length < 2) {
    return 0;
  }

  let qi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  let boundaryHits = 0;
  let firstMatchIndex = -1;
  let lastMatchIndex = -1;

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      if (firstMatchIndex === -1) {
        firstMatchIndex = ti;
      }
      if (lastMatchIndex === ti - 1) {
        consecutive += 1;
      } else {
        consecutive = 1;
      }
      if (consecutive > maxConsecutive) {
        maxConsecutive = consecutive;
      }
      if (ti === 0 || WORD_BOUNDARY_RE.test(target[ti - 1])) {
        boundaryHits += 1;
      }
      lastMatchIndex = ti;
      qi += 1;
    }
  }

  if (qi !== query.length) {
    return 0;
  }

  const span = Math.max(query.length, lastMatchIndex - firstMatchIndex + 1);
  // Reject ultra-sparse accidental subsequence hits scattered across long identifiers
  const maxAllowedSpan = Math.max(query.length * 3, query.length + 6);
  if (span > maxAllowedSpan) {
    return 0;
  }
  const density = query.length / span;
  const score =
    26 +
    density * 28 +
    Math.min(18, maxConsecutive * 4) +
    Math.min(16, boundaryHits * 5) -
    Math.min(10, firstMatchIndex * 0.25);
  return Math.max(12, Math.round(score * 100) / 100);
}

/**
 * Scores an item against multi-token queries (AND semantics across whitespace-separated tokens).
 */
export function scoreCommandPaletteItem(
  tokens: readonly string[],
  item: Pick<CommandPaletteItem, 'title' | 'subtitle' | 'badge' | 'keywords' | 'techKeywords'>,
): number {
  if (tokens.length === 0) return 0;

  let total = 0;
  for (const token of tokens) {
    let bestTokenScore = 0;

    const titleScore = fuzzyScoreText(token, item.title);
    if (titleScore > bestTokenScore) {
      bestTokenScore = titleScore * 1.15;
    }

    if (item.subtitle) {
      const subScore = fuzzyScoreText(token, item.subtitle) * 0.85;
      if (subScore > bestTokenScore) {
        bestTokenScore = subScore;
      }
    }

    if (item.badge) {
      const badgeScore = fuzzyScoreText(token, item.badge) * 0.78;
      if (badgeScore > bestTokenScore) {
        bestTokenScore = badgeScore;
      }
    }

    for (const kw of item.keywords) {
      const kwScore = fuzzyScoreText(token, kw) * 0.8;
      if (kwScore > bestTokenScore) {
        bestTokenScore = kwScore;
      }
    }

    for (const kw of item.techKeywords) {
      const kwScore = fuzzyScoreText(token, kw) * 0.72;
      if (kwScore > bestTokenScore) {
        bestTokenScore = kwScore;
      }
    }

    if (bestTokenScore <= 0) {
      return 0;
    }
    total += bestTokenScore;
  }

  return Math.round((total / tokens.length) * 100) / 100;
}

function resolveSessionStatusMeta(
  status: AcpSessionStatus,
  archived: boolean,
  locale: ResolvedLocale,
): { label: string; tone: CommandPaletteStatusTone; keywords: string[] } {
  const dict = getDictionary(locale);
  if (archived) {
    return {
      label: dict.commandPalette.archivedBadge,
      tone: 'muted',
      keywords: ['archived', 'archive', 'guidang', '归档', '历史'],
    };
  }
  switch (status) {
    case 'running':
      return {
        label: dict.acpSession.statusLabels.running,
        tone: 'accent',
        keywords: ['running', 'active', 'zhixing', '运行中', '执行中'],
      };
    case 'waiting':
      return {
        label: dict.acpSession.statusLabels.waitingConfirm,
        tone: 'warning',
        keywords: ['waiting', 'pending', 'confirm', 'dengdai', '待审批', '待确认', '等待'],
      };
    case 'done':
      return {
        label: dict.acpSession.statusLabels.done,
        tone: 'success',
        keywords: ['done', 'completed', 'finished', 'wancheng', '已完成'],
      };
    case 'error':
      return {
        label: dict.acpSession.statusLabels.error,
        tone: 'danger',
        keywords: ['error', 'failed', 'yichang', '出错', '异常', '错误'],
      };
    default:
      return {
        label: dict.acpSession.statusLabels.idle,
        tone: 'muted',
        keywords: ['idle', 'ready', 'daiming', '待命', '空闲'],
      };
  }
}

function artifactKindSearchKeywords(kind: WidgetArtifactKind): string[] {
  switch (kind) {
    case 'graph':
      return ['graph', 'living graph', 'tupu', '过程图谱', '图谱', '流程图'];
    case 'pr':
      return ['pr', 'pull request', 'review', 'daima', '代码评审'];
    case 'markdown':
      return ['markdown', 'md', 'doc', 'document', 'wendang', '文档', '报告'];
    case 'html':
      return ['html', 'page', 'web', 'interactive', 'wangye', '交互页面', '网页'];
    case 'rich':
      return ['rich', 'card', 'summary', 'shuju', '数据卡', '摘要'];
  }
}

function collectVisibleLayoutsByCanvas(
  bundles: readonly WidgetBundleDto[],
  activeCanvasId: string,
  layoutsByCanvas?: Readonly<Record<string, readonly CanvasLayoutItem[]>>,
): Map<string, CanvasLayoutItem[]> {
  const map = new Map<string, CanvasLayoutItem[]>();

  if (layoutsByCanvas) {
    for (const [cid, items] of Object.entries(layoutsByCanvas)) {
      const visible = items.filter((item) => item.visible);
      if (visible.length > 0) {
        map.set(cid, visible);
      }
    }
  }

  // Always prefer live `bundles` layouts for the active canvas so optimistic moves/additions are instant.
  const activeVisible: CanvasLayoutItem[] = [];
  for (const bundle of bundles) {
    if (
      bundle.layout &&
      bundle.layout.visible &&
      (bundle.layout.canvasId || activeCanvasId) === activeCanvasId
    ) {
      activeVisible.push(bundle.layout);
    }
  }
  map.set(activeCanvasId, activeVisible);
  return map;
}

function collectHiddenLayoutsByCanvas(
  bundles: readonly WidgetBundleDto[],
  activeCanvasId: string,
  layoutsByCanvas?: Readonly<Record<string, readonly CanvasLayoutItem[]>>,
): Map<string, CanvasLayoutItem[]> {
  const map = new Map<string, CanvasLayoutItem[]>();

  if (layoutsByCanvas) {
    for (const [cid, items] of Object.entries(layoutsByCanvas)) {
      const hidden = items.filter((item) => !item.visible);
      if (hidden.length > 0) {
        map.set(cid, hidden);
      }
    }
  }

  // Always prefer live `bundles` layouts for the active canvas so optimistic collapses/expands are instant.
  const activeHidden: CanvasLayoutItem[] = [];
  for (const bundle of bundles) {
    if (
      bundle.layout &&
      !bundle.layout.visible &&
      (bundle.layout.canvasId || activeCanvasId) === activeCanvasId
    ) {
      activeHidden.push(bundle.layout);
    }
  }
  map.set(activeCanvasId, activeHidden);
  return map;
}

/**
 * Builds the complete searchable item catalog across all 5 groups:
 * 1. Canvases
 * 2. AI Conversations (active & archived)
 * 3. Deliverables & Process Graphs (artifacts)
 * 4. Canvas Cards (non-artifact widgets)
 * 5. Quick Actions
 */
export function buildCommandPaletteItems(input: CommandPaletteBuildInput): CommandPaletteItem[] {
  const locale = input.locale ?? getCurrentLocale();
  const dict = getDictionary(locale);
  const cp = dict.commandPalette;
  const isMac = input.isMac ?? isMacPlatform();
  const items: CommandPaletteItem[] = [];

  const canvasNameMap = new Map<string, string>();
  for (const c of input.canvases) {
    canvasNameMap.set(c.id, resolveCanvasDisplayName(c, locale));
  }

  const visibleLayoutsByCanvas = collectVisibleLayoutsByCanvas(
    input.bundles,
    input.activeCanvasId,
    input.layoutsByCanvas,
  );
  const hiddenLayoutsByCanvas = collectHiddenLayoutsByCanvas(
    input.bundles,
    input.activeCanvasId,
    input.layoutsByCanvas,
  );

  // Count visible cards and active sessions per canvas for canvas metadata
  const cardCountByCanvas = new Map<string, number>();
  for (const [cid, layouts] of visibleLayoutsByCanvas.entries()) {
    cardCountByCanvas.set(cid, layouts.length);
  }
  const activeSessionCountByCanvas = new Map<string, number>();
  for (const session of input.sessions) {
    if (session.visible && session.archivedAt == null) {
      const cid = session.canvasId || 'default';
      activeSessionCountByCanvas.set(cid, (activeSessionCountByCanvas.get(cid) ?? 0) + 1);
    }
  }

  // 1. Canvases
  input.canvases.forEach((canvas, idx) => {
    const displayName = canvasNameMap.get(canvas.id) ?? canvas.name;
    const isActive = canvas.id === input.activeCanvasId;
    const cardCount = cardCountByCanvas.get(canvas.id) ?? 0;
    const sessionCount = activeSessionCountByCanvas.get(canvas.id) ?? 0;
    const shortcutHint = idx < 9 ? `${isMac ? '⌘' : 'Ctrl+'}${idx + 1}` : undefined;

    items.push({
      id: `canvas:${canvas.id}`,
      group: 'canvases',
      title: displayName,
      subtitle: cp.canvasStats(cardCount, sessionCount),
      badge: isActive ? cp.currentCanvasBadge : undefined,
      badgeTone: isActive ? 'accent' : undefined,
      shortcutHint,
      devMeta: input.developerMode ? canvas.id : undefined,
      featuredOnEmpty: true,
      priority: isActive ? 90 : 80 - idx,
      keywords: [
        displayName,
        canvas.name,
        'canvas',
        'huabu',
        '画布',
        'switch',
        'qiehuan',
        '切换',
        isActive ? cp.currentCanvasBadge : '',
      ].filter(Boolean),
      techKeywords: [canvas.id],
      payload: { kind: 'canvas', canvasId: canvas.id },
    });
  });

  // 2. AI Conversations (active & archived)
  const sortedSessions = [...input.sessions].sort((a, b) => {
    const aArchived = !a.visible || a.archivedAt != null;
    const bArchived = !b.visible || b.archivedAt != null;
    if (aArchived !== bArchived) return aArchived ? 1 : -1;
    const aCurrent = a.canvasId === input.activeCanvasId;
    const bCurrent = b.canvasId === input.activeCanvasId;
    if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  });

  const activeCanvasHasSessions = sortedSessions.some(
    (s) => s.visible && s.archivedAt == null && s.canvasId === input.activeCanvasId,
  );

  sortedSessions.forEach((session, idx) => {
    const archived = !session.visible || session.archivedAt != null;
    const targetCanvasId = session.canvasId || 'default';
    const canvasLabel = canvasNameMap.get(targetCanvasId) ?? targetCanvasId;
    const cwdName = extractCwdName(session.cwd);
    const engineMeta = getAcpEngineMeta(session.engine);
    const status = session.status ?? 'idle';
    const statusMeta = resolveSessionStatusMeta(status, archived, locale);
    const isCurrentCanvas = targetCanvasId === input.activeCanvasId;

    const subtitleParts = [cwdName, !isCurrentCanvas ? canvasLabel : cp.onCurrentCanvasLabel].filter(
      Boolean,
    );
    const devMeta = input.developerMode
      ? `${engineMeta.label} · ${session.sessionId}`
      : undefined;

    items.push({
      id: `session:${session.sessionId}`,
      group: 'sessions',
      title: session.title || cwdName || cp.untitledSession,
      subtitle: subtitleParts.join(' · '),
      badge: statusMeta.label,
      badgeTone: statusMeta.tone,
      devMeta,
      supportsSecondaryAction: true,
      secondaryActionLabel: cp.openFocusAction,
      featuredOnEmpty: !archived && (isCurrentCanvas || (!activeCanvasHasSessions && idx < 4)),
      priority:
        (archived ? 20 : 75) +
        (isCurrentCanvas ? 15 : 0) +
        (session.status === 'waiting' ? 12 : session.status === 'running' ? 10 : 0) -
        Math.min(15, idx * 0.2),
      keywords: [
        session.title,
        cwdName,
        session.cwd,
        canvasLabel,
        ...statusMeta.keywords,
        'chat',
        'conversation',
        'session',
        'ai',
        'duihua',
        'huihua',
        '对话',
        '会话',
        '助手',
      ].filter(Boolean),
      techKeywords: [
        session.sessionId,
        session.engine,
        engineMeta.label,
        status,
        session.model ?? '',
        'acp',
      ].filter(Boolean),
      payload: {
        kind: 'session',
        sessionId: session.sessionId,
        canvasId: targetCanvasId,
        archived,
        status,
      },
    });
  });

  // Index bundles by widgetId for fast lookup
  const bundleById = new Map<string, WidgetBundleDto>();
  for (const b of input.bundles) {
    bundleById.set(b.package.manifest.id, b);
  }

  // Collect placements across canvases: Map<widgetId, Array<{ canvasId, layout }>>
  const placementsByWidget = new Map<string, Array<{ canvasId: string; layout: CanvasLayoutItem }>>();
  for (const [cid, layouts] of visibleLayoutsByCanvas.entries()) {
    for (const layout of layouts) {
      const list = placementsByWidget.get(layout.widgetId) ?? [];
      list.push({ canvasId: cid, layout });
      placementsByWidget.set(layout.widgetId, list);
    }
  }
  const hiddenPlacementsByWidget = new Map<
    string,
    Array<{ canvasId: string; layout: CanvasLayoutItem }>
  >();
  for (const [cid, layouts] of hiddenLayoutsByCanvas.entries()) {
    for (const layout of layouts) {
      const list = hiddenPlacementsByWidget.get(layout.widgetId) ?? [];
      list.push({ canvasId: cid, layout });
      hiddenPlacementsByWidget.set(layout.widgetId, list);
    }
  }

  // 3. Deliverables & Process Graphs (Artifacts) and 4. Canvas Cards (Widgets)
  for (const bundle of input.bundles) {
    const manifest = bundle.package.manifest;
    const widgetId = manifest.id;
    const isArtifact = Boolean(manifest.artifact) || isArtifactWidgetId(widgetId);
    const placements = placementsByWidget.get(widgetId) ?? [];

    // Sort placements so active canvas comes first
    const orderedPlacements = [...placements].sort((a, b) => {
      if (a.canvasId === input.activeCanvasId) return -1;
      if (b.canvasId === input.activeCanvasId) return 1;
      return 0;
    });

    if (isArtifact) {
      const artifactKind: WidgetArtifactKind = manifest.artifact?.kind ?? 'markdown';
      const kindLabel = getArtifactKindBadgeLabel(artifactKind, locale);
      const displayTitle = resolveArtifactDisplayTitle(
        bundle,
        {
          artifactId: manifest.artifact?.artifactId ?? null,
          widgetId,
        },
        locale,
      );
      const rawStateObj =
        bundle.state?.state && typeof bundle.state.state === 'object' && !Array.isArray(bundle.state.state)
          ? (bundle.state.state as Record<string, unknown>)
          : null;
      const rawStateSummary = rawStateObj?.summary;
      const summary =
        typeof rawStateSummary === 'string' && rawStateSummary.trim().length > 0
          ? rawStateSummary.trim()
          : undefined;

      const archived = isArchivedArtifact(bundle);
      if (archived) {
        const originCanvasId =
          manifest.artifact?.archivedFromCanvasId?.trim() || input.activeCanvasId;
        const originCanvasLabel = canvasNameMap.get(originCanvasId) ?? originCanvasId;
        const subtitleParts = [
          summary && summary.length <= 36 ? summary : undefined,
          originCanvasLabel,
          cp.restoreArtifactHint,
        ].filter(Boolean);
        const devMeta = input.developerMode
          ? `${artifactKind} · ${manifest.artifact?.artifactId ?? widgetId}`
          : undefined;

        items.push({
          id: `artifact:${widgetId}:archived`,
          group: 'artifacts',
          title: displayTitle,
          subtitle: subtitleParts.join(' · '),
          badge: cp.archivedBadge,
          badgeTone: 'muted',
          secondaryBadge: kindLabel,
          devMeta,
          supportsSecondaryAction: true,
          secondaryActionLabel: cp.openFocusAction,
          featuredOnEmpty: false,
          priority: 25 + (artifactKind === 'graph' ? 4 : 0),
          keywords: [
            displayTitle,
            kindLabel,
            summary ?? '',
            originCanvasLabel,
            cp.archivedBadge,
            'archived',
            'archive',
            'restore',
            'guidang',
            'huifu',
            '归档',
            '已归档',
            '恢复',
            '历史',
            ...artifactKindSearchKeywords(artifactKind),
            'artifact',
            'deliverable',
            'chanwu',
            'jiaofu',
            '交付',
            '产物',
          ].filter(Boolean),
          techKeywords: [widgetId, manifest.artifact?.artifactId ?? '', artifactKind].filter(
            Boolean,
          ),
          payload: {
            kind: 'artifact',
            widgetId,
            canvasId: originCanvasId,
            artifactKind,
            layout: null,
            archived: true,
          },
        });
        continue;
      }

      const hiddenPlacements = [...(hiddenPlacementsByWidget.get(widgetId) ?? [])].sort((a, b) => {
        if (a.canvasId === input.activeCanvasId) return -1;
        if (b.canvasId === input.activeCanvasId) return 1;
        return 0;
      });

      const entries: Array<{
        canvasId: string;
        layout: CanvasLayoutItem | null;
        collapsed: boolean;
      }> =
        orderedPlacements.length > 0
          ? orderedPlacements.map((entry) => ({ ...entry, collapsed: false }))
          : hiddenPlacements.length > 0
            ? hiddenPlacements.map((entry) => ({ ...entry, collapsed: true }))
            : [
                {
                  canvasId: input.activeCanvasId,
                  layout: null as CanvasLayoutItem | null,
                  collapsed: false,
                },
              ];

      for (const entry of entries) {
        const isCurrentCanvas = entry.canvasId === input.activeCanvasId;
        const canvasLabel = canvasNameMap.get(entry.canvasId) ?? entry.canvasId;
        const subtitleParts = entry.collapsed
          ? [
              summary && summary.length <= 36 ? summary : undefined,
              !isCurrentCanvas ? canvasLabel : cp.onCurrentCanvasLabel,
              cp.expandArtifactHint,
            ].filter(Boolean)
          : [
              summary && summary.length <= 42 ? summary : undefined,
              !isCurrentCanvas ? canvasLabel : cp.onCurrentCanvasLabel,
            ].filter(Boolean);
        const devMeta = input.developerMode
          ? `${artifactKind} · ${manifest.artifact?.artifactId ?? widgetId}`
          : undefined;

        items.push({
          id: `artifact:${widgetId}:${entry.canvasId}`,
          group: 'artifacts',
          title: displayTitle,
          subtitle: subtitleParts.join(' · '),
          badge: entry.collapsed ? cp.collapsedBadge : kindLabel,
          badgeTone: entry.collapsed ? 'muted' : artifactKind === 'graph' ? 'accent' : 'muted',
          secondaryBadge: entry.collapsed ? kindLabel : undefined,
          devMeta,
          supportsSecondaryAction: true,
          secondaryActionLabel: cp.openFocusAction,
          featuredOnEmpty: !entry.collapsed && isCurrentCanvas && entry.layout !== null,
          priority: entry.collapsed
            ? (isCurrentCanvas ? 62 : 45) + (artifactKind === 'graph' ? 4 : 0)
            : (isCurrentCanvas ? 75 : 55) + (artifactKind === 'graph' ? 6 : 0),
          keywords: [
            displayTitle,
            kindLabel,
            summary ?? '',
            canvasLabel,
            ...(entry.collapsed
              ? [
                  cp.collapsedBadge,
                  'collapsed',
                  'hidden',
                  'expand',
                  'shouqi',
                  'zhankai',
                  '已收起',
                  '收起',
                  '展开',
                ]
              : []),
            ...artifactKindSearchKeywords(artifactKind),
            'artifact',
            'deliverable',
            'chanwu',
            'jiaofu',
            '交付',
            '产物',
          ].filter(Boolean),
          techKeywords: [widgetId, manifest.artifact?.artifactId ?? '', artifactKind].filter(
            Boolean,
          ),
          payload: {
            kind: 'artifact',
            widgetId,
            canvasId: entry.canvasId,
            artifactKind,
            layout: entry.layout,
            ...(entry.collapsed ? { collapsed: true } : {}),
          },
        });
      }
      continue;
    }

    // 4. Non-artifact Canvas Cards (Widgets)
    const widgetName = resolveWidgetName(manifest, locale);
    const categoryLabel = getRendererCategoryLabel(manifest.renderer, input.developerMode, locale);

    if (orderedPlacements.length > 0) {
      for (const entry of orderedPlacements) {
        const isCurrentCanvas = entry.canvasId === input.activeCanvasId;
        const canvasLabel = canvasNameMap.get(entry.canvasId) ?? entry.canvasId;
        const devMeta = input.developerMode ? `${widgetId} · ${manifest.renderer}` : undefined;

        items.push({
          id: `widget:${widgetId}:${entry.canvasId}`,
          group: 'widgets',
          title: widgetName,
          subtitle: isCurrentCanvas ? cp.onCurrentCanvasLabel : canvasLabel,
          badge: categoryLabel,
          badgeTone: 'muted',
          devMeta,
          featuredOnEmpty: isCurrentCanvas,
          priority: isCurrentCanvas ? 70 : 50,
          keywords: [
            widgetName,
            manifest.name,
            categoryLabel,
            canvasLabel,
            'card',
            'kapian',
            '卡片',
          ].filter(Boolean),
          techKeywords: [widgetId, manifest.renderer, 'widget', ...(manifest.topics ?? [])].filter(Boolean),
          payload: {
            kind: 'widget',
            widgetId,
            canvasId: entry.canvasId,
            layout: entry.layout,
          },
        });
      }
    } else {
      // Installed widget not currently placed on any canvas -> still searchable, Enter adds & centers on active canvas
      const devMeta = input.developerMode ? `${widgetId} · ${manifest.renderer}` : undefined;
      items.push({
        id: `widget:${widgetId}:unplaced`,
        group: 'widgets',
        title: widgetName,
        subtitle: cp.addToCurrentCanvasHint,
        badge: categoryLabel,
        badgeTone: 'muted',
        devMeta,
        featuredOnEmpty: false,
        priority: 30,
        keywords: [widgetName, manifest.name, categoryLabel, 'card', 'kapian', '卡片'].filter(
          Boolean,
        ),
        techKeywords: [widgetId, manifest.renderer, 'widget', ...(manifest.topics ?? [])].filter(Boolean),
        payload: {
          kind: 'widget',
          widgetId,
          canvasId: null,
          layout: null,
        },
      });
    }
  }

  // 5. Quick Actions
  const qa = cp.quickActions;
  const activeTheme = THEME_LIST.find((t) => t.id === input.activeThemeId) ?? THEME_LIST[0];
  const nextTheme =
    THEME_LIST[(THEME_LIST.findIndex((t) => t.id === input.activeThemeId) + 1) % THEME_LIST.length];

  const quickActions: CommandPaletteItem[] = [
    {
      id: 'action:fit-to-view',
      group: 'actions',
      title: qa.fitToViewTitle,
      subtitle: qa.fitToViewDesc,
      shortcutHint: '⇧1',
      featuredOnEmpty: true,
      priority: 100,
      keywords: [
        qa.fitToViewTitle,
        'fit',
        'fit to view',
        'zoom fit',
        'shipei',
        'shiying',
        '适应画布',
        '适配画布',
        '全部卡片',
      ],
      techKeywords: ['viewport', 'fit'],
      payload: { kind: 'action', actionId: 'fit-to-view' },
    },
    {
      id: 'action:reset-viewport',
      group: 'actions',
      title: qa.resetViewportTitle,
      subtitle: qa.resetViewportDesc,
      shortcutHint: '100%',
      featuredOnEmpty: true,
      priority: 96,
      keywords: [
        qa.resetViewportTitle,
        'reset',
        'reset viewport',
        '100%',
        'zoom reset',
        'chongzhi',
        '重置视口',
        '重置缩放',
      ],
      techKeywords: ['viewport', 'reset', 'scale'],
      payload: { kind: 'action', actionId: 'reset-viewport' },
    },
    {
      id: 'action:auto-layout-grid',
      group: 'actions',
      title: qa.autoLayoutGridTitle,
      subtitle: qa.autoLayoutGridDesc,
      featuredOnEmpty: true,
      priority: 94,
      keywords: [
        qa.autoLayoutGridTitle,
        'arrange',
        'layout',
        'grid',
        'zhengli',
        'wangge',
        '一键整理',
        '网格布局',
        '排版',
      ],
      techKeywords: ['auto-layout', 'grid'],
      payload: { kind: 'action', actionId: 'auto-layout-grid', layoutStrategy: 'grid' },
    },
    {
      id: 'action:auto-layout-masonry',
      group: 'actions',
      title: qa.autoLayoutMasonryTitle,
      subtitle: qa.autoLayoutMasonryDesc,
      featuredOnEmpty: false,
      priority: 86,
      keywords: [
        qa.autoLayoutMasonryTitle,
        'arrange',
        'layout',
        'masonry',
        'zhengli',
        'pubu',
        '一键整理',
        '瀑布流',
        '排版',
      ],
      techKeywords: ['auto-layout', 'masonry'],
      payload: { kind: 'action', actionId: 'auto-layout-masonry', layoutStrategy: 'masonry' },
    },
    {
      id: 'action:auto-layout-focus',
      group: 'actions',
      title: qa.autoLayoutFocusTitle,
      subtitle: qa.autoLayoutFocusDesc,
      featuredOnEmpty: false,
      priority: 85,
      keywords: [
        qa.autoLayoutFocusTitle,
        'arrange',
        'layout',
        'focus',
        'zhengli',
        'jujiao',
        '一键整理',
        '焦点布局',
        '聚焦布局',
      ],
      techKeywords: ['auto-layout', 'focus'],
      payload: { kind: 'action', actionId: 'auto-layout-focus', layoutStrategy: 'focus' },
    },
    {
      id: 'action:new-acp-session',
      group: 'actions',
      title: qa.newSessionTitle,
      subtitle: qa.newSessionDesc,
      shortcutHint: getNewAcpSessionShortcutHint(isMac),
      featuredOnEmpty: true,
      priority: 92,
      keywords: [
        qa.newSessionTitle,
        'new chat',
        'new session',
        'ai',
        'assistant',
        'xinjian',
        'duihua',
        '新建对话',
        '新建会话',
      ],
      techKeywords: ['acp', 'spawn', 'session'],
      payload: { kind: 'action', actionId: 'new-acp-session' },
    },
    {
      id: 'action:toggle-agent-drawer',
      group: 'actions',
      title: input.acpDrawerOpen ? qa.closeDrawerTitle : qa.openDrawerTitle,
      subtitle: qa.toggleDrawerDesc,
      featuredOnEmpty: true,
      priority: 90,
      keywords: [
        qa.openDrawerTitle,
        qa.closeDrawerTitle,
        'agent',
        'assistant',
        'drawer',
        'chouti',
        'zhushou',
        'AI 助手',
        '抽屉',
      ],
      techKeywords: ['acp-drawer', 'agent'],
      payload: { kind: 'action', actionId: 'toggle-agent-drawer' },
    },
    {
      id: 'action:new-canvas',
      group: 'actions',
      title: qa.newCanvasTitle,
      subtitle: qa.newCanvasDesc,
      featuredOnEmpty: true,
      priority: 88,
      keywords: [
        qa.newCanvasTitle,
        'new canvas',
        'create canvas',
        'xinjian',
        'huabu',
        '新建画布',
      ],
      techKeywords: ['canvas', 'create'],
      payload: { kind: 'action', actionId: 'new-canvas' },
    },
    {
      id: 'action:open-settings-appearance',
      group: 'actions',
      title: qa.openSettingsAppearanceTitle,
      subtitle: qa.openSettingsAppearanceDesc,
      shortcutHint: isMac ? '⌘,' : 'Ctrl+,',
      featuredOnEmpty: true,
      priority: 84,
      keywords: [
        qa.openSettingsAppearanceTitle,
        'settings',
        'preferences',
        'appearance',
        'theme',
        'shezhi',
        'waiguan',
        '设置',
        '外观',
      ],
      techKeywords: ['settings', 'appearance'],
      payload: {
        kind: 'action',
        actionId: 'open-settings-appearance',
        settingsTab: 'appearance',
      },
    },
    {
      id: 'action:open-settings-agent',
      group: 'actions',
      title: qa.openSettingsAgentTitle,
      subtitle: qa.openSettingsAgentDesc,
      featuredOnEmpty: false,
      priority: 74,
      keywords: [
        qa.openSettingsAgentTitle,
        'settings',
        'agent',
        'ai',
        'assistant',
        'shezhi',
        'zhushou',
        '设置',
        'AI 助手',
      ],
      techKeywords: ['settings', 'agent', 'acp'],
      payload: { kind: 'action', actionId: 'open-settings-agent', settingsTab: 'agent' },
    },
    {
      id: 'action:open-settings-notifications',
      group: 'actions',
      title: qa.openSettingsNotificationsTitle,
      subtitle: qa.openSettingsNotificationsDesc,
      featuredOnEmpty: false,
      priority: 73,
      keywords: [
        qa.openSettingsNotificationsTitle,
        'settings',
        'notifications',
        'rules',
        'alerts',
        'tongzhi',
        'guize',
        '通知规则',
        '设置',
      ],
      techKeywords: ['settings', 'notifications', 'rules', 'routing'],
      payload: {
        kind: 'action',
        actionId: 'open-settings-notifications',
        settingsTab: 'notifications',
      },
    },
    {
      id: 'action:open-settings-updates',
      group: 'actions',
      title: qa.openSettingsUpdatesTitle,
      subtitle: qa.openSettingsUpdatesDesc,
      featuredOnEmpty: false,
      priority: 72,
      keywords: [
        qa.openSettingsUpdatesTitle,
        'settings',
        'updates',
        'version',
        'about',
        'gengxin',
        'banben',
        '更新',
        '版本',
      ],
      techKeywords: ['settings', 'updates', 'updater'],
      payload: { kind: 'action', actionId: 'open-settings-updates', settingsTab: 'updates' },
    },
    {
      id: 'action:open-settings-desktop',
      group: 'actions',
      title: qa.openSettingsDesktopTitle,
      subtitle: qa.openSettingsDesktopDesc,
      featuredOnEmpty: false,
      priority: 70,
      keywords: [
        qa.openSettingsDesktopTitle,
        'settings',
        'desktop',
        'hotkey',
        'shortcut',
        'kuaijiejian',
        'chuangkou',
        '窗口',
        '快捷键',
      ],
      techKeywords: ['settings', 'desktop'],
      payload: { kind: 'action', actionId: 'open-settings-desktop', settingsTab: 'desktop' },
    },
    {
      id: 'action:open-settings-examples',
      group: 'actions',
      title: qa.openSettingsExamplesTitle,
      subtitle: qa.openSettingsExamplesDesc,
      featuredOnEmpty: false,
      priority: 69,
      keywords: [
        qa.openSettingsExamplesTitle,
        'gallery',
        'examples',
        'cards',
        'shili',
        'kapian',
        '示例卡片',
      ],
      techKeywords: ['settings', 'examples', 'widgets'],
      payload: { kind: 'action', actionId: 'open-settings-examples', settingsTab: 'examples' },
    },
    {
      id: 'action:cycle-theme',
      group: 'actions',
      title: qa.cycleThemeTitle,
      subtitle: qa.cycleThemeDesc(activeTheme.name, nextTheme.name),
      featuredOnEmpty: true,
      priority: 82,
      keywords: [
        qa.cycleThemeTitle,
        'theme',
        'dark',
        'light',
        'color',
        'zhuti',
        'shense',
        'qianse',
        '切换主题',
        '深色',
        '浅色',
      ],
      techKeywords: ['theme', activeTheme.id, nextTheme.id],
      payload: { kind: 'action', actionId: 'cycle-theme', themeId: nextTheme.id },
    },
    ...THEME_LIST.map<CommandPaletteItem>((theme) => {
      const isCurrent = theme.id === input.activeThemeId;
      return {
        id: `action:select-theme:${theme.id}`,
        group: 'actions',
        title: qa.selectThemeTitle(theme.name),
        subtitle: theme.mode === 'dark' ? qa.darkThemeHint : qa.lightThemeHint,
        badge: isCurrent ? cp.activeBadge : undefined,
        badgeTone: isCurrent ? 'accent' : undefined,
        featuredOnEmpty: false,
        priority: isCurrent ? 62 : 66,
        keywords: [
          theme.name,
          theme.mode,
          'theme',
          'zhuti',
          '切换主题',
          theme.mode === 'dark' ? '深色' : '浅色',
          theme.mode === 'dark' ? 'dark' : 'light',
        ],
        techKeywords: ['theme', theme.id],
        payload: {
          kind: 'action',
          actionId: `select-theme:${theme.id}` as CommandPaletteQuickActionId,
          themeId: theme.id,
        },
      };
    }),
    {
      id: 'action:open-notifications',
      group: 'actions',
      title: qa.openNotificationsTitle,
      subtitle: qa.openNotificationsDesc,
      badge:
        input.unreadNotificationCount > 0
          ? cp.unreadCountBadge(input.unreadNotificationCount)
          : undefined,
      badgeTone: input.unreadNotificationCount > 0 ? 'warning' : undefined,
      featuredOnEmpty: input.unreadNotificationCount > 0,
      priority: input.unreadNotificationCount > 0 ? 83 : 68,
      keywords: [
        qa.openNotificationsTitle,
        'notifications',
        'alerts',
        'tongzhi',
        'tixing',
        '通知中心',
        '提醒',
      ],
      techKeywords: ['notifications'],
      payload: { kind: 'action', actionId: 'open-notifications' },
    },
    {
      id: 'action:open-hitl-inbox',
      group: 'actions',
      title: qa.openInboxTitle,
      subtitle: qa.openInboxDesc,
      badge:
        input.pendingHitlCount > 0 ? cp.pendingCountBadge(input.pendingHitlCount) : undefined,
      badgeTone: input.pendingHitlCount > 0 ? 'accent' : undefined,
      featuredOnEmpty: input.pendingHitlCount > 0,
      priority: input.pendingHitlCount > 0 ? 85 : 67,
      keywords: [
        qa.openInboxTitle,
        'inbox',
        'pending',
        'confirm',
        'shoujianxiang',
        'daichuli',
        '待处理',
        '收件箱',
        '交互',
      ],
      techKeywords: ['hitl', 'inbox', 'ask'],
      payload: { kind: 'action', actionId: 'open-hitl-inbox' },
    },
    {
      id: 'action:toggle-minimap',
      group: 'actions',
      title: input.minimapVisible === false ? qa.showMinimapTitle : qa.hideMinimapTitle,
      subtitle: qa.toggleMinimapDesc,
      featuredOnEmpty: false,
      priority: 81,
      keywords: [
        qa.showMinimapTitle,
        qa.hideMinimapTitle,
        'minimap',
        'map',
        'overview',
        'xiaoditu',
        'ditu',
        '小地图',
        '缩略图',
        '导航图',
        '地图',
      ],
      techKeywords: ['minimap', 'canvas-minimap', 'viewport'],
      payload: { kind: 'action', actionId: 'toggle-minimap' },
    },
  ];

  items.push(...quickActions);
  return items;
}

export interface SearchCommandPaletteOptions {
  maxPerGroupOnEmpty?: number;
  maxActionsOnEmpty?: number;
  maxPerGroupOnSearch?: number;
}

/**
 * Pure search & grouping function:
 * - Empty query: returns curated high-frequency quick actions + canvases + active items on current canvas.
 * - Non-empty query: case-insensitive multi-token fuzzy search scored & sorted within the 5 canonical groups.
 */
export function searchCommandPalette(
  items: readonly CommandPaletteItem[],
  rawQuery: string,
  options: SearchCommandPaletteOptions = {},
): CommandPaletteSearchResult {
  const query = rawQuery.trim();
  const maxOnEmpty = options.maxPerGroupOnEmpty ?? 6;
  const maxActionsOnEmpty = options.maxActionsOnEmpty ?? 4;
  const maxOnSearch = options.maxPerGroupOnSearch ?? 12;

  if (!query) {
    const sections: CommandPaletteSection[] = [];
    for (const group of COMMAND_PALETTE_EMPTY_GROUP_ORDER) {
      const limit = group === 'actions' ? maxActionsOnEmpty : maxOnEmpty;
      const matched = items
        .filter((item) => item.group === group && item.featuredOnEmpty)
        .sort((a, b) => b.priority - a.priority || a.title.localeCompare(b.title))
        .slice(0, limit);
      if (matched.length > 0) {
        sections.push({ group, items: matched });
      }
    }
    const flatItems = sections.flatMap((s) => s.items);
    return {
      query,
      sections,
      flatItems,
      totalCount: flatItems.length,
    };
  }

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scoredByGroup = new Map<
    CommandPaletteGroupId,
    Array<{ item: CommandPaletteItem; score: number }>
  >();

  for (const item of items) {
    const score = scoreCommandPaletteItem(tokens, item);
    if (score <= 0) continue;
    const list = scoredByGroup.get(item.group) ?? [];
    list.push({ item, score });
    scoredByGroup.set(item.group, list);
  }

  const sectionsWithMeta: Array<{
    group: CommandPaletteGroupId;
    items: CommandPaletteItem[];
    bestScore: number;
    canonicalIndex: number;
  }> = [];
  COMMAND_PALETTE_SEARCH_GROUP_ORDER.forEach((group, canonicalIndex) => {
    const list = scoredByGroup.get(group);
    if (!list || list.length === 0) return;
    list.sort(
      (a, b) =>
        b.score - a.score ||
        b.item.priority - a.item.priority ||
        a.item.title.localeCompare(b.item.title),
    );
    sectionsWithMeta.push({
      group,
      items: list.slice(0, maxOnSearch).map((entry) => entry.item),
      bestScore: list[0].score,
      canonicalIndex,
    });
  });

  // Keep canonical 5-group ordering when relevance tiers are comparable, while promoting
  // a clearly stronger exact/prefix match tier above weak secondary matches.
  sectionsWithMeta.sort((a, b) => {
    const tierDiff = Math.floor(b.bestScore / 25) - Math.floor(a.bestScore / 25);
    if (tierDiff !== 0) return tierDiff;
    return a.canonicalIndex - b.canonicalIndex;
  });

  const sections: CommandPaletteSection[] = sectionsWithMeta.map(({ group, items: groupItems }) => ({
    group,
    items: groupItems,
  }));

  const flatItems = sections.flatMap((s) => s.items);
  return {
    query,
    sections,
    flatItems,
    totalCount: flatItems.length,
  };
}
