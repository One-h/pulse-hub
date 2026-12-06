export type ConfigFieldKind = 'number' | 'integer' | 'string' | 'boolean' | 'select';

export interface ConfigFieldSpec {
  key: string;
  kind: ConfigFieldKind;
  title: string;
  description?: string;
  defaultValue?: number | string | boolean;
  minimum?: number;
  maximum?: number;
  step?: number;
  options?: Array<string | number>;
  required: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a JSON Schema `configSchema` object into lightweight form field specifications.
 */
export function parseConfigSchemaFields(
  schema: Record<string, unknown> | null | undefined,
): ConfigFieldSpec[] {
  if (!isPlainRecord(schema)) return [];
  const rawProps = schema.properties;
  if (!isPlainRecord(rawProps)) return [];

  const requiredSet = new Set<string>(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === 'string')
      : [],
  );

  const fields: ConfigFieldSpec[] = [];
  for (const [key, rawField] of Object.entries(rawProps)) {
    if (!isPlainRecord(rawField)) continue;

    const rawEnum = Array.isArray(rawField.enum)
      ? rawField.enum.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
      : undefined;

    const rawType = typeof rawField.type === 'string' ? rawField.type : undefined;
    let kind: ConfigFieldKind;
    if (rawEnum && rawEnum.length > 0) {
      kind = 'select';
    } else if (rawType === 'boolean') {
      kind = 'boolean';
    } else if (rawType === 'integer') {
      kind = 'integer';
    } else if (rawType === 'number') {
      kind = 'number';
    } else if (rawType === 'string') {
      kind = 'string';
    } else if (typeof rawField.default === 'boolean') {
      kind = 'boolean';
    } else if (typeof rawField.default === 'number') {
      kind = Number.isInteger(rawField.default) ? 'integer' : 'number';
    } else {
      kind = 'string';
    }

    const title =
      typeof rawField.title === 'string' && rawField.title.trim().length > 0
        ? rawField.title.trim()
        : key;
    const description =
      typeof rawField.description === 'string' && rawField.description.trim().length > 0
        ? rawField.description.trim()
        : undefined;

    const defaultValue =
      typeof rawField.default === 'string' ||
      typeof rawField.default === 'number' ||
      typeof rawField.default === 'boolean'
        ? rawField.default
        : undefined;

    const minimum = typeof rawField.minimum === 'number' ? rawField.minimum : undefined;
    const maximum = typeof rawField.maximum === 'number' ? rawField.maximum : undefined;
    const step =
      typeof rawField.multipleOf === 'number'
        ? rawField.multipleOf
        : kind === 'integer'
          ? 1
          : undefined;

    fields.push({
      key,
      kind,
      title,
      description,
      defaultValue,
      minimum,
      maximum,
      step,
      options: rawEnum,
      required: requiredSet.has(key),
    });
  }

  return fields;
}

export function hasConfigSchemaFields(
  schema: Record<string, unknown> | null | undefined,
): boolean {
  return parseConfigSchemaFields(schema).length > 0;
}

/**
 * Merge `configSchema` defaults with persisted user config values.
 */
export function resolveWidgetConfig(
  schema: Record<string, unknown> | null | undefined,
  savedConfig?: Record<string, unknown> | null,
): Record<string, unknown> {
  const fields = parseConfigSchemaFields(schema);
  const resolved: Record<string, unknown> = {};

  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      resolved[field.key] = field.defaultValue;
    } else if (field.kind === 'boolean') {
      resolved[field.key] = false;
    } else if (field.kind === 'select' && field.options && field.options.length > 0) {
      resolved[field.key] = field.options[0];
    }
  }

  if (isPlainRecord(savedConfig)) {
    for (const [k, v] of Object.entries(savedConfig)) {
      if (v !== undefined) {
        resolved[k] = v;
      }
    }
  }

  return resolved;
}

export function validateAndNormalizeConfigValues(
  fields: ConfigFieldSpec[],
  draft: Record<string, unknown>,
):
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; errors: Record<string, string> } {
  const config: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const raw = draft[field.key];

    if (field.kind === 'boolean') {
      config[field.key] = Boolean(raw);
      continue;
    }

    if (field.kind === 'number' || field.kind === 'integer') {
      const numeric =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== ''
            ? Number(raw)
            : NaN;

      if (!Number.isFinite(numeric)) {
        if (!field.required && (raw === undefined || raw === '')) {
          if (field.defaultValue !== undefined) {
            config[field.key] = field.defaultValue;
          }
          continue;
        }
        errors[field.key] = `${field.title} 必须是有效数字`;
        continue;
      }

      if (field.kind === 'integer' && !Number.isInteger(numeric)) {
        errors[field.key] = `${field.title} 必须是整数`;
        continue;
      }
      if (field.minimum !== undefined && numeric < field.minimum) {
        errors[field.key] = `${field.title} 不能小于 ${field.minimum}`;
        continue;
      }
      if (field.maximum !== undefined && numeric > field.maximum) {
        errors[field.key] = `${field.title} 不能大于 ${field.maximum}`;
        continue;
      }
      config[field.key] = numeric;
      continue;
    }

    if (field.kind === 'select' && field.options) {
      const matched = field.options.find((opt) => String(opt) === String(raw));
      if (matched === undefined) {
        errors[field.key] = `${field.title} 选项无效`;
        continue;
      }
      config[field.key] = matched;
      continue;
    }

    const text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
    if (field.required && text.trim() === '') {
      errors[field.key] = `${field.title} 不能为空`;
      continue;
    }
    config[field.key] = text;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, config };
}
