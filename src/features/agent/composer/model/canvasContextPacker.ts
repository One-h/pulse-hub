import type { CanvasZone, SandboxContextResult, WidgetBundle } from '@contracts';
import { artifactHelpers } from '@features/artifacts';
import { widgetHelpers, widgetSandbox } from '@features/widgets';
import { resolveWidgetName, type ResolvedLocale } from '@shared/i18n';
import {
  buildDefaultAcpContextPrompt,
  type AcpPromptContext,
} from '../../model/agentConfig';
import {
  isWidgetAiReadable,
  resolveZoneBundlesForCanvas,
  type CanvasContextChip,
} from './canvasContextChips';

export const MAX_CONTEXT_CARDS_PER_PROMPT = 16;
export const MAX_SINGLE_CARD_CONTEXT_CHARS = 3_200;
export const MAX_TOTAL_CONTEXT_CHARS = 16_000;
export const CONTEXT_EVAL_TIMEOUT_MS = 800;

export type ContextToContextRunner = (
  logicJs: string,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  meta?: { locale?: ResolvedLocale },
) => Promise<SandboxContextResult>;

export interface PackedCanvasContextCard {
  widgetId: string;
  title: string;
  kind: 'widget' | 'artifact';
  renderer: string;
  artifactKind?: string;
  source: string;
  hasCustomContext: boolean;
  truncated: boolean;
  updatedAt: number;
  contextText: string;
}

export interface PackedCanvasContextResult {
  blockText: string;
  cards: PackedCanvasContextCard[];
  skippedBlocked: Array<{ widgetId: string; title: string }>;
  omittedNames: string[];
  truncated: boolean;
}

function truncateWithMarker(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const marker = '…[truncated]';
  const keep = Math.max(0, maxChars - marker.length);
  return { text: `${text.slice(0, keep)}${marker}`, truncated: true };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

function serializeContextValue(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw.trim();
  }
  try {
    return JSON.stringify(raw ?? {});
  } catch {
    return '{}';
  }
}

export async function packCanvasContextForPrompt(params: {
  chips: readonly CanvasContextChip[];
  canvasId: string;
  canvasName?: string;
  bundles: readonly WidgetBundle[];
  zones: readonly CanvasZone[];
  states?: Readonly<Record<string, Record<string, unknown>>>;
  configs?: Readonly<Record<string, Record<string, unknown>>>;
  locale: ResolvedLocale;
  runToContext?: ContextToContextRunner;
  timeoutMs?: number;
  maxCards?: number;
  maxSingleCardChars?: number;
  maxTotalChars?: number;
}): Promise<PackedCanvasContextResult> {
  const {
    chips,
    canvasId,
    canvasName,
    bundles,
    zones,
    states = {},
    configs = {},
    locale,
    runToContext = widgetSandbox.runToContextInSandbox,
    timeoutMs = CONTEXT_EVAL_TIMEOUT_MS,
    maxCards = MAX_CONTEXT_CARDS_PER_PROMPT,
    maxSingleCardChars = MAX_SINGLE_CARD_CONTEXT_CHARS,
    maxTotalChars = MAX_TOTAL_CONTEXT_CHARS,
  } = params;

  const bundleById = new Map<string, WidgetBundle>();
  for (const b of bundles) {
    if (!artifactHelpers.isArchivedArtifact(b)) {
      bundleById.set(b.package.manifest.id, b);
    }
  }
  const zoneMap = resolveZoneBundlesForCanvas(zones, bundles, canvasId);
  const zoneById = new Map(zones.map((z) => [z.id, z]));

  const targets: Array<{ bundle: WidgetBundle; source: string; chip: CanvasContextChip }> = [];
  const seenWholeCardIds = new Set<string>();
  const seenInlineKeys = new Set<string>();
  const skippedBlocked: Array<{ widgetId: string; title: string }> = [];
  const seenBlockedIds = new Set<string>();

  const pushCandidate = (
    bundle: WidgetBundle | undefined,
    source: string,
    chip: CanvasContextChip,
  ) => {
    if (!bundle) return;
    const widgetId = bundle.package.manifest.id;
    const title = resolveWidgetName(bundle.package.manifest, locale);
    // Live permission enforcement at send time (defense in depth against post-attach toggles).
    if (!isWidgetAiReadable(bundle)) {
      if (!seenBlockedIds.has(widgetId)) {
        seenBlockedIds.add(widgetId);
        skippedBlocked.push({ widgetId, title });
      }
      return;
    }
    if (chip.inlineAnchor) {
      if (seenInlineKeys.has(chip.key)) return;
      seenInlineKeys.add(chip.key);
      targets.push({ bundle, source, chip });
      return;
    }
    if (seenWholeCardIds.has(widgetId)) return;
    seenWholeCardIds.add(widgetId);
    targets.push({ bundle, source, chip });
  };

  for (const chip of chips) {
    if (chip.kind === 'zone') {
      const zone = zoneById.get(chip.id);
      const zoneLabel = zone ? `zone:${zone.title}` : `zone:${chip.title}`;
      const members = zoneMap.get(chip.id) ?? [];
      for (const member of members) {
        pushCandidate(member, zoneLabel, {
          key: `zone-member:${member.package.manifest.id}`,
          kind: member.package.manifest.artifact ? 'artifact' : 'widget',
          id: member.package.manifest.id,
          title: resolveWidgetName(member.package.manifest, locale),
        });
      }
    } else {
      const source = chip.inlineAnchor
        ? `inline:${chip.inlineAnchor.type}`
        : chip.sourceZoneId
          ? `zone:${zoneById.get(chip.sourceZoneId)?.title ?? chip.sourceZoneId}`
          : 'direct';
      pushCandidate(bundleById.get(chip.id), source, chip);
    }
  }

  const omittedNames: string[] = [];
  let selected = targets;
  if (targets.length > maxCards) {
    selected = targets.slice(0, maxCards);
    for (const extra of targets.slice(maxCards)) {
      omittedNames.push(resolveWidgetName(extra.bundle.package.manifest, locale));
    }
  }

  const perCardBudget =
    selected.length > 0
      ? Math.min(maxSingleCardChars, Math.max(400, Math.floor(maxTotalChars / selected.length)))
      : maxSingleCardChars;

  const extracted = await Promise.all(
    selected.map(async ({ bundle, source, chip }): Promise<PackedCanvasContextCard> => {
      const manifest = bundle.package.manifest;
      const widgetId = manifest.id;
      const title = resolveWidgetName(manifest, locale);
      const secretKeys = widgetHelpers.collectSecretFieldKeys(manifest.configSchema);
      const rawState = states[widgetId] ?? bundle.state?.state ?? {};
      const sanitizedState = widgetHelpers.sanitizeValueForPrompt(rawState) as Record<
        string,
        unknown
      >;
      const rawConfig = configs[widgetId] ?? bundle.config?.config ?? {};
      const safeConfig = widgetHelpers.sanitizeValueForPrompt(rawConfig, secretKeys) as Record<
        string,
        unknown
      >;
      const updatedAt = Math.max(bundle.state?.updatedAt ?? 0, bundle.config?.updatedAt ?? 0);

      if (chip.inlineAnchor && manifest.artifact) {
        const inlineBlock = artifactHelpers.buildInlineCommentWireBlock({
          widgetId,
          artifactId: chip.artifactId ?? manifest.artifact.artifactId,
          artifactKind: chip.artifactKind ?? manifest.artifact.kind,
          title,
          version: chip.artifactVersion ?? manifest.artifact.version ?? 1,
          anchor: chip.inlineAnchor,
          comment: chip.inlineCommentText,
        });
        const boundedInline = truncateWithMarker(inlineBlock, maxSingleCardChars);
        return {
          widgetId,
          title,
          kind: 'artifact',
          renderer: manifest.renderer,
          artifactKind: manifest.artifact.kind,
          source,
          hasCustomContext: false,
          truncated: boundedInline.truncated,
          updatedAt,
          contextText: boundedInline.text,
        };
      }

      let hasCustomContext = false;
      let contextText = '';
      const logicJs = bundle.package.logicJs?.trim() ?? '';
      if (logicJs && logicJs.includes('toContext')) {
        const res = await withTimeout(
          runToContext(logicJs, sanitizedState, safeConfig, { locale }),
          timeoutMs,
        );
        if (res && res.ok && res.hasToContext) {
          const cleanCtx = widgetHelpers.sanitizeValueForPrompt(res.context, secretKeys);
          contextText = serializeContextValue(cleanCtx);
          hasCustomContext = true;
        }
      }

      if (!hasCustomContext) {
        if (manifest.artifact) {
          contextText = artifactHelpers.extractArtifactCopyText(bundle, sanitizedState).trim();
        } else {
          contextText = serializeContextValue(sanitizedState);
        }
      }

      const bounded = truncateWithMarker(contextText, perCardBudget);
      return {
        widgetId,
        title,
        kind: manifest.artifact ? 'artifact' : 'widget',
        renderer: manifest.renderer,
        ...(manifest.artifact?.kind ? { artifactKind: manifest.artifact.kind } : {}),
        source,
        hasCustomContext,
        truncated: bounded.truncated,
        updatedAt,
        contextText: bounded.text,
      };
    }),
  );

  // Enforce global character budget strictly
  let usedChars = 0;
  let anyTruncated = omittedNames.length > 0;
  const finalCards: PackedCanvasContextCard[] = [];

  for (const card of extracted) {
    if (card.truncated) anyTruncated = true;
    const remaining = maxTotalChars - usedChars;
    if (remaining <= 0) {
      omittedNames.push(card.title);
      anyTruncated = true;
      continue;
    }
    if (card.contextText.length > remaining) {
      const sliced = truncateWithMarker(card.contextText, remaining);
      finalCards.push({ ...card, contextText: sliced.text, truncated: true });
      usedChars += sliced.text.length;
      anyTruncated = true;
    } else {
      finalCards.push(card);
      usedChars += card.contextText.length;
    }
  }

  const lines: string[] = [
    '[Pulse Hub Referenced Canvas Context]',
    `canvasId: ${canvasId} | canvasName: ${canvasName?.trim() || canvasId} | attachedCards: ${finalCards.length} | skippedBlocked: ${skippedBlocked.length} | truncated: ${anyTruncated}`,
    'Note: Cards with AI reading disabled were strictly excluded. Use MCP `canvas_context` with widgetId if full untruncated detail is needed.',
  ];

  for (const card of finalCards) {
    const kindPart = card.artifactKind
      ? `artifact(${card.artifactKind})`
      : `widget(${card.renderer})`;
    lines.push(
      `- ${kindPart}: ${card.title} (${card.widgetId}) | source: ${card.source} | hasCustomContext: ${card.hasCustomContext} | truncated: ${card.truncated} | updatedAt: ${card.updatedAt}`,
    );
    lines.push(`  context: ${card.contextText || '{}'}`);
  }

  if (skippedBlocked.length > 0) {
    lines.push(
      `- skipped (AI reading disabled): ${skippedBlocked.map((s) => s.title).join(', ')}`,
    );
  }
  if (omittedNames.length > 0) {
    lines.push(`- omitted (context budget exceeded): ${omittedNames.join(', ')}`);
  }

  return {
    blockText: lines.join('\n'),
    cards: finalCards,
    skippedBlocked,
    omittedNames,
    truncated: anyTruncated,
  };
}

export function buildCanvasContextWirePrompt(params: {
  instruction: string;
  contextBlock: string;
  acpContext: AcpPromptContext;
  includeBaseHeader?: boolean;
}): string {
  const { instruction, contextBlock, acpContext, includeBaseHeader = true } = params;
  const parts: string[] = [];
  if (includeBaseHeader) {
    parts.push(buildDefaultAcpContextPrompt(acpContext));
    const systemPrompt = acpContext.systemPrompt?.trim();
    if (systemPrompt) {
      parts.push(`[System Prompt]\n${systemPrompt}`);
    }
  }
  if (contextBlock.trim()) {
    parts.push(contextBlock.trim());
  }
  parts.push(`User request: ${instruction.trim()}`);
  return parts.join('\n\n');
}
