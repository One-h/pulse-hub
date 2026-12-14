/**
 * Normalizes a dynamic JSON value (e.g. widget state or config record from Rust contracts)
 * into a plain key-value object, returning `{}` for non-object payloads.
 */
export function toPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
