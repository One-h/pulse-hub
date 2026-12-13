import React from 'react';
import { useI18n } from '@shared/i18n';

interface SvgCardProps {
  title: string;
  state: Record<string, unknown>;
}

/**
 * Strip potentially dangerous active script constructs from plugin-supplied SVG markup
 * while preserving declarative vector geometry and `--ph-*` Design Token variables.
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
  return rawSvg
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const SvgCard: React.FC<SvgCardProps> = ({ title, state }) => {
  const { t } = useI18n();
  const overrideBg =
    typeof state.overrideBg === 'string' && state.overrideBg.trim()
      ? state.overrideBg.trim()
      : undefined;

  const fallbackSvg =
    '<svg viewBox="0 0 284 184" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
    '<rect x="0" y="0" width="284" height="184" rx="10" fill="var(--ph-surface, #13151a)" />' +
    '<circle cx="52" cy="92" r="24" fill="none" stroke="var(--ph-border-strong, rgba(255,255,255,0.16))" stroke-width="6" />' +
    '<circle cx="52" cy="92" r="24" fill="none" stroke="var(--ph-accent, #7c8cf8)" stroke-width="6" stroke-dasharray="150.8" stroke-dashoffset="96" stroke-linecap="round" transform="rotate(-90 52 92)" />' +
    '<text x="94" y="84" fill="var(--ph-text-primary, #f3f4f6)" font-size="14" font-weight="600" style="font-family: var(--ph-font-sans)">' +
    escapeXml(title) +
    '</text>' +
    '<text x="94" y="106" fill="var(--ph-text-muted, #6b7280)" font-size="11" style="font-family: var(--ph-font-mono)">' +
    escapeXml(t.cards.waitingTelemetry) +
    '</text>' +
    '</svg>';

  const rawSvg = typeof state.svg === 'string' ? state.svg : fallbackSvg;
  const safeSvg = sanitizeSvgMarkup(rawSvg);

  return (
    <div
      className="svg-card-wrap"
      style={overrideBg ? { background: overrideBg } : undefined}
      dangerouslySetInnerHTML={{ __html: safeSvg }}
    />
  );
};
