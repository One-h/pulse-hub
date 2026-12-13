function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
