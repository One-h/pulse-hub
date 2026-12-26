import React, { useMemo } from 'react';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { CanvasContextChip } from '../model/canvasContextChips';
import './acp-context-feed.css';

export interface AcpContextChipsBarProps {
  chips: readonly CanvasContextChip[];
  skippedBlockedNames?: readonly string[];
  onRemoveChip: (chipKey: string) => void;
  onClearAll?: () => void;
}

export const AcpContextChipsBar: React.FC<AcpContextChipsBarProps> = React.memo(
  function AcpContextChipsBar({
    chips,
    skippedBlockedNames = [],
    onRemoveChip,
    onClearAll,
  }) {
    const { t } = useI18n();
    const cf = t.contextFeed;
    const isDevMode = useDeveloperMode();

    const skippedNames = useMemo(() => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const name of skippedBlockedNames) {
        if (name && !seen.has(name)) {
          seen.add(name);
          out.push(name);
        }
      }
      for (const chip of chips) {
        if (chip.kind === 'zone' && chip.skippedBlockedNames) {
          for (const name of chip.skippedBlockedNames) {
            if (name && !seen.has(name)) {
              seen.add(name);
              out.push(name);
            }
          }
        }
      }
      return out;
    }, [chips, skippedBlockedNames]);

    if (chips.length === 0 && skippedNames.length === 0) {
      return null;
    }

    const skippedSummary =
      skippedNames.length > 3
        ? `${skippedNames.slice(0, 3).join('、')} +${skippedNames.length - 3}`
        : skippedNames.join('、');

    return (
      <div
        className="acp-context-chips-wrap"
        data-testid="acp-context-chips-bar"
        aria-label={cf.chipsBarAria}
      >
        {chips.length > 0 && (
          <div className="acp-context-chips-row">
            {chips.map((chip) => {
              const inlineAnchor = chip.inlineAnchor;
              const badge = inlineAnchor
                ? cf.inlineAnchorBadges[inlineAnchor.type]
                : chip.kind === 'zone'
                  ? cf.zoneBadge
                  : chip.kind === 'artifact'
                    ? cf.artifactBadge
                    : cf.widgetBadge;
              const zoneMeta =
                chip.kind === 'zone' && chip.memberCount !== undefined
                  ? cf.zoneCountMeta(chip.memberCount, chip.skippedBlockedCount ?? 0)
                  : null;
              const inlineMeta = inlineAnchor
                ? [
                    chip.artifactVersion ? `v${chip.artifactVersion}` : null,
                    inlineAnchor.label,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : null;
              const tooltipParts = [chip.title];
              if (inlineMeta) tooltipParts.push(inlineMeta);
              if (inlineAnchor?.excerpt) tooltipParts.push(inlineAnchor.excerpt);
              if (zoneMeta) tooltipParts.push(zoneMeta);
              if (isDevMode) {
                if (chip.artifactId) tooltipParts.push(chip.artifactId);
                if (inlineAnchor?.anchorId) tooltipParts.push(inlineAnchor.anchorId);
                tooltipParts.push(chip.id);
              }
              return (
                <span
                  key={chip.key}
                  className={`acp-context-chip is-${chip.kind}${inlineAnchor ? ` is-inline-anchor anchor-${inlineAnchor.type}` : ''}${chip.zoneColor ? ` tone-${chip.zoneColor}` : ''}`}
                  data-testid="acp-context-chip"
                  data-chip-kind={chip.kind}
                  data-chip-id={chip.id}
                  data-anchor-type={inlineAnchor?.type}
                  data-anchor-id={inlineAnchor?.anchorId}
                  title={tooltipParts.join(' · ')}
                >
                  <span className="acp-context-chip-badge">{badge}</span>
                  <span className="acp-context-chip-title">{chip.title}</span>
                  {inlineMeta && <span className="acp-context-chip-meta">{inlineMeta}</span>}
                  {zoneMeta && <span className="acp-context-chip-meta">{zoneMeta}</span>}
                  <button
                    type="button"
                    className="acp-context-chip-remove"
                    data-testid="acp-context-chip-remove"
                    aria-label={cf.removeChipAria(chip.title)}
                    onClick={() => onRemoveChip(chip.key)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
            {onClearAll && chips.length > 1 && (
              <button
                type="button"
                className="acp-context-chips-clear"
                data-testid="acp-context-chips-clear"
                title={cf.clearAllTitle}
                onClick={onClearAll}
              >
                {cf.clearAllBtn}
              </button>
            )}
          </div>
        )}
        {skippedNames.length > 0 && (
          <div
            className="acp-context-skipped-notice"
            data-testid="acp-context-skipped-notice"
            role="status"
          >
            <span aria-hidden="true">🔒</span>
            <span>{cf.skippedBlockedNotice(skippedNames.length, skippedSummary)}</span>
          </div>
        )}
      </div>
    );
  },
);
