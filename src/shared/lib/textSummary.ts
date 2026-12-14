export function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function stripLightMarkdown(raw: string): string {
  return collapseWhitespace(
    raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^[-*+]\s+/gm, '')
      .replace(/[*_`~]/g, ''),
  );
}

export function truncateText(raw: string, maxChars: number): string {
  const clean = collapseWhitespace(raw);
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

export function firstMeaningfulSentence(raw: string, maxChars = 110): string {
  const stripped = stripLightMarkdown(raw);
  if (!stripped) return '';
  const match = stripped.match(/^.+?[。！？.!?](?=\s|$)/);
  const candidate = match ? match[0] : stripped;
  return truncateText(candidate, maxChars);
}
