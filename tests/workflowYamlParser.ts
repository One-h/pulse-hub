export type YamlPrimitive = string | number | boolean | null;
export type YamlValue = YamlPrimitive | YamlValue[] | YamlObject;
export interface YamlObject {
  [key: string]: YamlValue;
}

interface IndexedLine {
  lineNo: number;
  indent: number;
  raw: string;
  trimmed: string;
}

function parseScalar(rawValue: string): YamlValue {
  const value = rawValue.trim();
  if (value === '' || value === 'null' || value === '~') {
    return null;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  if (/^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (inner === '') {
      return [];
    }
    return inner.split(',').map((item) => parseScalar(item));
  }
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function splitKeyValue(text: string): { key: string; rest: string } | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === ':') {
      const next = text[i + 1];
      if (next === undefined || next === ' ') {
        const key = text.slice(0, i).trim();
        const rest = text.slice(i + 1).trim();
        if (key.length > 0) {
          return { key, rest };
        }
      }
    }
  }
  return null;
}

/**
 * Minimal, strict YAML subset parser tailored for GitHub Actions workflow files.
 * Handles nested mappings, block/inline sequences, scalars, comments, and block scalars (| / >).
 */
export function parseWorkflowYaml(source: string): YamlObject {
  const rawLines = source.replace(/\r\n/g, '\n').split('\n');
  const lines: IndexedLine[] = rawLines.map((raw, idx) => {
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    return { lineNo: idx + 1, indent, raw, trimmed };
  });

  const nextSignificant = (startIndex: number): number => {
    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trimmed !== '' && !line.trimmed.startsWith('#')) {
        return i;
      }
      i += 1;
    }
    return -1;
  };

  const readBlockScalar = (
    startIndex: number,
    parentIndent: number,
  ): { value: string; nextIndex: number } => {
    const contentLines: string[] = [];
    let blockIndent: number | null = null;
    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trimmed === '') {
        contentLines.push('');
        i += 1;
        continue;
      }
      if (line.indent <= parentIndent) {
        break;
      }
      if (blockIndent === null) {
        blockIndent = line.indent;
      }
      contentLines.push(line.raw.slice(Math.min(blockIndent, line.indent)));
      i += 1;
    }
    return { value: contentLines.join('\n').trimEnd(), nextIndex: i };
  };

  const parseNode = (startIndex: number, minIndent: number): { value: YamlValue; nextIndex: number } => {
    const firstIdx = nextSignificant(startIndex);
    if (firstIdx === -1 || lines[firstIdx].indent < minIndent) {
      return { value: null, nextIndex: firstIdx === -1 ? lines.length : firstIdx };
    }

    const baseIndent = lines[firstIdx].indent;
    if (lines[firstIdx].trimmed.startsWith('- ')) {
      const items: YamlValue[] = [];
      let i = firstIdx;
      while (i < lines.length) {
        const idx = nextSignificant(i);
        if (idx === -1 || lines[idx].indent < baseIndent) {
          i = idx === -1 ? lines.length : idx;
          break;
        }
        const line = lines[idx];
        if (line.indent !== baseIndent || !line.trimmed.startsWith('- ')) {
          i = idx;
          break;
        }
        const itemBody = line.trimmed.slice(2).trim();
        const kv = splitKeyValue(itemBody);
        if (!kv) {
          items.push(parseScalar(itemBody));
          i = idx + 1;
          continue;
        }
        const itemObj: YamlObject = {};
        const itemFieldIndent = baseIndent + 2;
        if (kv.rest === '|' || kv.rest === '|-' || kv.rest === '>' || kv.rest === '>-') {
          const scalar = readBlockScalar(idx + 1, itemFieldIndent);
          itemObj[kv.key] = scalar.value;
          i = scalar.nextIndex;
        } else if (kv.rest === '') {
          const child = parseNode(idx + 1, itemFieldIndent + 1);
          itemObj[kv.key] = child.value;
          i = child.nextIndex;
        } else {
          itemObj[kv.key] = parseScalar(kv.rest);
          i = idx + 1;
        }

        while (i < lines.length) {
          const nextIdx = nextSignificant(i);
          if (nextIdx === -1 || lines[nextIdx].indent < itemFieldIndent) {
            i = nextIdx === -1 ? lines.length : nextIdx;
            break;
          }
          const nextLine = lines[nextIdx];
          if (nextLine.indent !== itemFieldIndent || nextLine.trimmed.startsWith('- ')) {
            i = nextIdx;
            break;
          }
          const subKv = splitKeyValue(nextLine.trimmed);
          if (!subKv) {
            throw new Error(`Invalid YAML mapping entry at line ${nextLine.lineNo}: ${nextLine.raw}`);
          }
          if (subKv.rest === '|' || subKv.rest === '|-' || subKv.rest === '>' || subKv.rest === '>-') {
            const scalar = readBlockScalar(nextIdx + 1, itemFieldIndent);
            itemObj[subKv.key] = scalar.value;
            i = scalar.nextIndex;
          } else if (subKv.rest === '') {
            const child = parseNode(nextIdx + 1, itemFieldIndent + 1);
            itemObj[subKv.key] = child.value;
            i = child.nextIndex;
          } else {
            itemObj[subKv.key] = parseScalar(subKv.rest);
            i = nextIdx + 1;
          }
        }
        items.push(itemObj);
      }
      return { value: items, nextIndex: i };
    }

    const obj: YamlObject = {};
    let i = firstIdx;
    while (i < lines.length) {
      const idx = nextSignificant(i);
      if (idx === -1 || lines[idx].indent < baseIndent) {
        i = idx === -1 ? lines.length : idx;
        break;
      }
      const line = lines[idx];
      if (line.indent !== baseIndent) {
        throw new Error(`Unexpected YAML indentation at line ${line.lineNo}: ${line.raw}`);
      }
      const kv = splitKeyValue(line.trimmed);
      if (!kv) {
        throw new Error(`Expected key: value at line ${line.lineNo}: ${line.raw}`);
      }
      if (kv.rest === '|' || kv.rest === '|-' || kv.rest === '>' || kv.rest === '>-') {
        const scalar = readBlockScalar(idx + 1, baseIndent);
        obj[kv.key] = scalar.value;
        i = scalar.nextIndex;
      } else if (kv.rest === '') {
        const child = parseNode(idx + 1, baseIndent + 1);
        obj[kv.key] = child.value;
        i = child.nextIndex;
      } else {
        obj[kv.key] = parseScalar(kv.rest);
        i = idx + 1;
      }
    }
    return { value: obj, nextIndex: i };
  };

  const parsed = parseNode(0, 0).value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Workflow root must be a YAML mapping');
  }
  return parsed;
}

export function asObject(value: YamlValue | undefined, label: string): YamlObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected object for ${label}`);
  }
  return value;
}

export function asArray(value: YamlValue | undefined, label: string): YamlValue[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected array for ${label}`);
  }
  return value;
}

export interface WorkflowStep {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: YamlObject;
  env?: YamlObject;
}

export function getSteps(job: YamlObject, label: string): WorkflowStep[] {
  return asArray(job.steps, `${label}.steps`).map((step, idx) => {
    const obj = asObject(step, `${label}.steps[${idx}]`);
    return {
      id: typeof obj.id === 'string' ? obj.id : undefined,
      name: typeof obj.name === 'string' ? obj.name : undefined,
      if: typeof obj.if === 'string' ? obj.if : undefined,
      uses: typeof obj.uses === 'string' ? obj.uses : undefined,
      run: typeof obj.run === 'string' ? obj.run : undefined,
      with:
        obj.with && typeof obj.with === 'object' && !Array.isArray(obj.with)
          ? obj.with
          : undefined,
      env:
        obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env) ? obj.env : undefined,
    };
  });
}

export function findStepByUsesPrefix(steps: WorkflowStep[], prefix: string): WorkflowStep {
  const step = steps.find((candidate) => candidate.uses?.startsWith(prefix));
  if (!step) {
    throw new Error(`Missing step using ${prefix}`);
  }
  return step;
}

export function getMatrixTargets(job: YamlObject, label: string): Array<{ os: string; target: string }> {
  const strategy = asObject(job.strategy, `${label}.strategy`);
  const matrix = asObject(strategy.matrix, `${label}.strategy.matrix`);
  const include = asArray(matrix.include, `${label}.strategy.matrix.include`);
  return include.map((entry, idx) => {
    const row = asObject(entry, `${label}.strategy.matrix.include[${idx}]`);
    if (typeof row.os !== 'string' || typeof row.target !== 'string') {
      throw new Error(`Matrix entry ${idx} in ${label} must define string os and target`);
    }
    return { os: row.os, target: row.target };
  });
}
