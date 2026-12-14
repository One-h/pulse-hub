import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export type ConfigFieldKind =
  | 'number'
  | 'integer'
  | 'string'
  | 'boolean'
  | 'select'
  | 'color'
  | 'secret';

export interface ConfigFieldSpec {
  key: string;
  kind: ConfigFieldKind;
  title: string;
  description?: string;
  placeholder?: string;
  defaultValue?: number | string | boolean;
  minimum?: number;
  maximum?: number;
  step?: number;
  options?: Array<string | number>;
  format?: string;
  required: boolean;
  isAppearanceOverride: boolean;
}

export interface ConfigReadinessIssue {
  field: ConfigFieldSpec;
  reason: string;
}

export interface ConfigReadinessResult {
  ready: boolean;
  missingRequiredFields: ConfigFieldSpec[];
  invalidRequiredFields: ConfigReadinessIssue[];
}

const APPEARANCE_OVERRIDE_KEY_SET = new Set([
  'overrideBg',
  'overrideAccent',
  'overrideBorder',
  'overrideText',
  'overrideTrack',
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const NAMED_COLOR_RE = /^[a-zA-Z]{3,24}$/;
const CSS_COLOR_FUNC_PREFIX_RE =
  /^(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\([a-zA-Z0-9\s.,%#/()-]+\)$/;
const CSS_VAR_COLOR_RE = /^var\(--ph-[a-z0-9-]+\)$/;
const SAFE_SECRET_KEY_RE = /^[^\s{}]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasBalancedParens(input: string, maxDepth = 3): boolean {
  let depth = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '(') {
      depth += 1;
      if (depth > maxDepth) return false;
    } else if (input[i] === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Validate CSS color values safely, blocking `url(...)`, `expression(...)`,
 * and style-breaking tokens while allowing standard CSS colors and `--ph-*` variables.
 */
export function sanitizeCssColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('url(') ||
    lower.includes('expression(') ||
    lower.includes('javascript:') ||
    /[;{}"'<>\\]/.test(trimmed)
  ) {
    return undefined;
  }
  if (
    HEX_COLOR_RE.test(trimmed) ||
    NAMED_COLOR_RE.test(trimmed) ||
    CSS_VAR_COLOR_RE.test(trimmed) ||
    (CSS_COLOR_FUNC_PREFIX_RE.test(trimmed) && hasBalancedParens(trimmed))
  ) {
    return trimmed;
  }
  return undefined;
}

export function normalizeHexForColorInput(raw: unknown, fallback = '#7c8cf8'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return trimmed.slice(0, 7).toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed) || /^#[0-9a-fA-F]{4}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function isValidSecretKeyName(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return SAFE_SECRET_KEY_RE.test(trimmed);
}

export function isAppearanceOverrideKey(
  key: string,
  rawField?: Record<string, unknown>,
): boolean {
  return (
    APPEARANCE_OVERRIDE_KEY_SET.has(key) ||
    /^override[A-Z]/.test(key) ||
    rawField?.['x-section'] === 'appearance'
  );
}

/**
 * Parse a JSON Schema `configSchema` object into rich form field specifications.
 */
export function parseConfigSchemaFields(
  schema: Record<string, unknown> | null | undefined,
  locale?: ResolvedLocale,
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
      ? rawField.enum.filter(
          (v): v is string | number => typeof v === 'string' || typeof v === 'number',
        )
      : undefined;

    const rawType = typeof rawField.type === 'string' ? rawField.type : undefined;
    const rawFormat =
      typeof rawField.format === 'string' && rawField.format.trim().length > 0
        ? rawField.format.trim()
        : undefined;
    const isAppearanceOverride = isAppearanceOverrideKey(key, rawField);

    let kind: ConfigFieldKind;
    if (rawEnum && rawEnum.length > 0) {
      kind = 'select';
    } else if (rawType === 'boolean') {
      kind = 'boolean';
    } else if (rawType === 'integer') {
      kind = 'integer';
    } else if (rawType === 'number') {
      kind = 'number';
    } else if (rawFormat === 'secret') {
      kind = 'secret';
    } else if (rawFormat === 'color' || (isAppearanceOverride && (rawType === 'string' || !rawType))) {
      kind = 'color';
    } else if (rawType === 'string') {
      kind = 'string';
    } else if (typeof rawField.default === 'boolean') {
      kind = 'boolean';
    } else if (typeof rawField.default === 'number') {
      kind = Number.isInteger(rawField.default) ? 'integer' : 'number';
    } else {
      kind = 'string';
    }

    const overrideTitles = getDictionary(locale).configSchema.appearanceOverrideTitles;
    const title =
      typeof rawField.title === 'string' && rawField.title.trim().length > 0
        ? rawField.title.trim()
        : overrideTitles[key] ?? key;
    const description =
      typeof rawField.description === 'string' && rawField.description.trim().length > 0
        ? rawField.description.trim()
        : undefined;
    const placeholder =
      typeof rawField['x-placeholder'] === 'string' && rawField['x-placeholder'].trim().length > 0
        ? rawField['x-placeholder'].trim()
        : typeof rawField.placeholder === 'string' && rawField.placeholder.trim().length > 0
          ? rawField.placeholder.trim()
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
      placeholder,
      defaultValue,
      minimum,
      maximum,
      step,
      options: rawEnum,
      format: rawFormat,
      required: requiredSet.has(key),
      isAppearanceOverride,
    });
  }

  return fields;
}

export function hasConfigSchemaFields(
  schema: Record<string, unknown> | null | undefined,
): boolean {
  return parseConfigSchemaFields(schema).length > 0;
}

export function partitionConfigFields(fields: ConfigFieldSpec[]): {
  coreFields: ConfigFieldSpec[];
  appearanceFields: ConfigFieldSpec[];
} {
  const coreFields: ConfigFieldSpec[] = [];
  const appearanceFields: ConfigFieldSpec[] = [];
  for (const field of fields) {
    if (field.isAppearanceOverride) {
      appearanceFields.push(field);
    } else {
      coreFields.push(field);
    }
  }
  return { coreFields, appearanceFields };
}

/**
 * Merge `configSchema` defaults with persisted user config values.
 */
export function resolveWidgetConfig(
  schema: Record<string, unknown> | null | undefined,
  savedConfig?: Record<string, unknown> | null,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  if (isPlainRecord(schema) && isPlainRecord(schema.properties)) {
    const requiredSet = new Set<string>(
      Array.isArray(schema.required)
        ? schema.required.filter((item): item is string => typeof item === 'string')
        : [],
    );

    for (const [key, rawField] of Object.entries(schema.properties)) {
      if (!isPlainRecord(rawField)) continue;

      const rawEnum = Array.isArray(rawField.enum)
        ? rawField.enum.filter(
            (v): v is string | number => typeof v === 'string' || typeof v === 'number',
          )
        : undefined;
      const rawType = typeof rawField.type === 'string' ? rawField.type : undefined;

      const defaultValue =
        typeof rawField.default === 'string' ||
        typeof rawField.default === 'number' ||
        typeof rawField.default === 'boolean'
          ? rawField.default
          : undefined;

      if (defaultValue !== undefined) {
        resolved[key] = defaultValue;
        continue;
      }

      const isSelect = Boolean(rawEnum && rawEnum.length > 0);
      const isBoolean =
        !isSelect && (rawType === 'boolean' || (!rawType && typeof rawField.default === 'boolean'));

      if (isBoolean) {
        resolved[key] = false;
      } else if (isSelect && !requiredSet.has(key) && rawEnum && rawEnum.length > 0) {
        resolved[key] = rawEnum[0];
      }
    }
  }

  if (isPlainRecord(savedConfig)) {
    for (const [k, v] of Object.entries(savedConfig)) {
      if (v !== undefined && v !== null) {
        resolved[k] = v;
      }
    }
  }

  return resolved;
}

export function validateAndNormalizeConfigValues(
  fields: ConfigFieldSpec[],
  draft: Record<string, unknown>,
  options?: { availableSecretKeys?: Set<string>; locale?: ResolvedLocale },
):
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; errors: Record<string, string> } {
  const msgs = getDictionary(options?.locale).configSchema;
  const config: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const raw = draft[field.key];

    if (field.kind === 'boolean') {
      config[field.key] = Boolean(raw);
      continue;
    }

    if (field.kind === 'number' || field.kind === 'integer') {
      const isBlank =
        raw === undefined ||
        raw === null ||
        (typeof raw === 'string' && raw.trim() === '');

      if (isBlank) {
        if (field.required) {
          errors[field.key] = msgs.requiredEmpty(field.title);
        } else if (field.defaultValue !== undefined) {
          config[field.key] = field.defaultValue;
        }
        continue;
      }

      const numeric =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string'
            ? Number(raw)
            : NaN;

      if (!Number.isFinite(numeric)) {
        errors[field.key] = msgs.invalidNumber(field.title);
        continue;
      }

      if (field.kind === 'integer' && !Number.isInteger(numeric)) {
        errors[field.key] = msgs.invalidInteger(field.title);
        continue;
      }
      if (field.minimum !== undefined && numeric < field.minimum) {
        errors[field.key] = msgs.minValue(field.title, field.minimum);
        continue;
      }
      if (field.maximum !== undefined && numeric > field.maximum) {
        errors[field.key] = msgs.maxValue(field.title, field.maximum);
        continue;
      }
      config[field.key] = numeric;
      continue;
    }

    if (field.kind === 'select' && field.options) {
      if (raw === undefined || raw === null || raw === '') {
        if (field.required) {
          errors[field.key] = msgs.selectRequired(field.title);
        }
        continue;
      }
      const matched = field.options.find((opt) => String(opt) === String(raw));
      if (matched === undefined) {
        errors[field.key] = msgs.invalidOption(field.title);
        continue;
      }
      config[field.key] = matched;
      continue;
    }

    if (field.kind === 'color') {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (!text) {
        if (field.required) {
          errors[field.key] = msgs.requiredEmpty(field.title);
          continue;
        }
        config[field.key] = '';
        continue;
      }
      const safe = sanitizeCssColor(text);
      if (!safe) {
        errors[field.key] = msgs.invalidCssColor(field.title);
        continue;
      }
      config[field.key] = safe;
      continue;
    }

    if (field.kind === 'secret') {
      const keyName = typeof raw === 'string' ? raw.trim() : '';
      if (!keyName) {
        if (field.required) {
          errors[field.key] = msgs.secretRequired(field.title);
          continue;
        }
        config[field.key] = '';
        continue;
      }
      if (!isValidSecretKeyName(keyName)) {
        errors[field.key] = msgs.invalidSecretName(field.title);
        continue;
      }
      if (options?.availableSecretKeys && !options.availableSecretKeys.has(keyName)) {
        errors[field.key] = msgs.missingVaultSecret(keyName);
        continue;
      }
      config[field.key] = keyName;
      continue;
    }

    const text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
    if (field.required && text.trim() === '') {
      errors[field.key] = msgs.requiredEmpty(field.title);
      continue;
    }
    config[field.key] = text;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, config };
}

/**
 * Evaluate whether all required config fields (including bound encrypted secrets when known)
 * are satisfied for a widget. Used to render the canvas Setup State and gate data sources.
 */
export function evaluateWidgetConfigReadiness(
  schema: Record<string, unknown> | null | undefined,
  savedConfig?: Record<string, unknown> | null,
  availableSecretKeys?: Set<string>,
  locale?: ResolvedLocale,
): ConfigReadinessResult {
  if (!isPlainRecord(schema)) {
    return { ready: true, missingRequiredFields: [], invalidRequiredFields: [] };
  }

  const fields = parseConfigSchemaFields(schema, locale);
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));
  const requiredKeys = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];

  if (requiredKeys.length === 0) {
    return { ready: true, missingRequiredFields: [], invalidRequiredFields: [] };
  }

  const msgs = getDictionary(locale).configSchema;
  const resolved = resolveWidgetConfig(schema, savedConfig);
  const missingRequiredFields: ConfigFieldSpec[] = [];
  const invalidRequiredFields: ConfigReadinessIssue[] = [];
  const seen = new Set<string>();

  for (const key of requiredKeys) {
    if (seen.has(key)) continue;
    seen.add(key);

    const field: ConfigFieldSpec = fieldByKey.get(key) ?? {
      key,
      kind: 'string',
      title: key,
      required: true,
      isAppearanceOverride: false,
    };

    const val = resolved[key];
    if (val === undefined || val === null) {
      missingRequiredFields.push(field);
      continue;
    }

    if (field.kind === 'boolean') {
      if (typeof val !== 'boolean') {
        missingRequiredFields.push(field);
      }
      continue;
    }

    const check = validateAndNormalizeConfigValues(
      [field],
      { [key]: val },
      { availableSecretKeys, locale },
    );
    if (!check.ok) {
      const reason = check.errors[key] ?? msgs.incompleteConfig(field.title);
      if (
        typeof val === 'string' &&
        val.trim() === ''
      ) {
        missingRequiredFields.push(field);
      } else if (field.kind === 'secret' && availableSecretKeys && !availableSecretKeys.has(String(val).trim())) {
        invalidRequiredFields.push({ field, reason });
      } else {
        invalidRequiredFields.push({ field, reason });
      }
    }
  }

  return {
    ready: missingRequiredFields.length === 0 && invalidRequiredFields.length === 0,
    missingRequiredFields,
    invalidRequiredFields,
  };
}
