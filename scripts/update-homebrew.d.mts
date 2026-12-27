export function updateHomebrew(
  tag: string,
  dir: string,
  api?: (endpoint: string, body?: Record<string, string>) => unknown,
): string;
