import type { RichTone } from '@contracts';

const TOKEN_BOUNDARY_RE = /[\s"'()[\]{}<>，。；：！？,]/;
const NATURAL_BREAK_BEFORE_RE = /[\s\n.,;:!?。，；：！？、)）】」』>*\-"'\u4e00-\u9fff0-9`]/;
const NATURAL_BREAK_AFTER_RE = /^[\s\n\u4e00-\u9fffA-Z0-9([（【「『"'#*+\->•·]/;

function findClosingBackticksRun(input: string, searchFrom: number, tickLen: number): number {
  let idx = searchFrom;
  while (idx < input.length) {
    const pos = input.indexOf('`', idx);
    if (pos === -1) return -1;
    let run = 0;
    while (pos + run < input.length && input[pos + run] === '`') {
      run += 1;
    }
    if (run === tickLen) {
      return pos;
    }
    idx = pos + run;
  }
  return -1;
}

function isWindowsPathNewlineContext(raw: string, backslashIndex: number): boolean {
  let start = backslashIndex - 1;
  while (start >= 0 && !TOKEN_BOUNDARY_RE.test(raw[start])) {
    if (start >= 1 && raw[start - 1] === '\\' && raw[start] === 'n') {
      break;
    }
    start -= 1;
  }
  const beforeToken = raw.slice(start + 1, backslashIndex);

  let end = backslashIndex + 2;
  while (end < raw.length && !TOKEN_BOUNDARY_RE.test(raw[end])) {
    if (raw[end] === '\\' && raw[end + 1] === 'n') {
      break;
    }
    end += 1;
  }
  const afterToken = raw.slice(backslashIndex + 2, end);

  if (beforeToken.includes('\\') || afterToken.includes('\\')) {
    return true;
  }
  if (/(?:^|[^A-Za-z0-9_])[A-Za-z]:$/.test(beforeToken)) {
    if (/^[a-z_]/.test(afterToken) || /^[a-z0-9_.-]+\.[a-z0-9]+$/i.test(afterToken)) {
      return true;
    }
  }
  if (/[A-Za-z0-9_-]$/.test(beforeToken) && /^[a-z0-9_-]+\.[a-z0-9]+$/i.test(afterToken)) {
    return true;
  }
  return false;
}

/**
 * Safely restore double-escaped literal `\n` sequences (two-character backslash + `n`) into real
 * newlines for natural prose and list breaks while protecting backtick code spans and Windows paths.
 */
export function unescapeDoubleEscapedNewlines(raw: string): string {
  if (!raw.includes('\\n')) {
    return raw;
  }

  let out = '';
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < raw.length && raw[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeTick = findClosingBackticksRun(raw, i + tickLen, tickLen);
      if (closeTick !== -1) {
        out += raw.slice(i, closeTick + tickLen);
        i = closeTick + tickLen;
      } else {
        out += raw.slice(i, i + tickLen);
        i += tickLen;
      }
      continue;
    }

    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === '\\') {
        out += '\\\\';
        i += 2;
        continue;
      }
      if (next === 'n') {
        const isWinPath = isWindowsPathNewlineContext(raw, i);
        const prevChar = i > 0 ? out[out.length - 1] ?? '' : '';
        const nextChar = i + 2 < raw.length ? raw[i + 2] : '';
        const prevIsNatural = i === 0 || NATURAL_BREAK_BEFORE_RE.test(prevChar);
        const nextIsNatural =
          nextChar === '' ||
          NATURAL_BREAK_AFTER_RE.test(nextChar) ||
          raw.startsWith('\\n', i + 2);

        if (!isWinPath && (prevIsNatural || nextIsNatural)) {
          out += '\n';
        } else {
          out += '\\n';
        }
        i += 2;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Parse a free-form status/level/badge string into a canonical `RichTone`, returning `undefined`
 * when the value does not match any canonical tone or known alias (matching Rust `RichTone::parse_alias`).
 */
export function parseSemanticTone(raw: unknown): RichTone | undefined {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return undefined;
  if (
    s === 'danger' ||
    s === 'error' ||
    s === 'critical' ||
    s === 'failed' ||
    s === 'fail' ||
    s === 'alert' ||
    s === 'down'
  ) {
    return 'danger';
  }
  if (
    s === 'warning' ||
    s === 'warn' ||
    s === 'degraded' ||
    s === 'pending' ||
    s.includes('dirty')
  ) {
    return 'warning';
  }
  if (
    s === 'accent' ||
    s === 'info' ||
    s === 'active' ||
    s === 'running' ||
    s === 'untracked'
  ) {
    return 'accent';
  }
  if (
    s === 'muted' ||
    s === 'no-repo' ||
    s === 'offline' ||
    s === 'idle' ||
    s === 'debug' ||
    s === 'unknown' ||
    s === 'disabled'
  ) {
    return 'muted';
  }
  if (
    s === 'success' ||
    s === 'ok' ||
    s === 'healthy' ||
    s === 'clean' ||
    s === 'passed' ||
    s === 'pass' ||
    s === 'up' ||
    s === 'online' ||
    s === 'ready'
  ) {
    return 'success';
  }
  return undefined;
}

/**
 * Map free-form status/level/badge strings (e.g. `status_grid.status`, `log.level`, card `badgeTone`)
 * to a canonical `RichTone` with a fallback when unrecognized.
 */
export function resolveSemanticTone(raw: unknown, fallback: RichTone = 'success'): RichTone {
  return parseSemanticTone(raw) ?? fallback;
}
